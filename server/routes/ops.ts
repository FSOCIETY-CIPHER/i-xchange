import { z } from "zod";
import { randomUUID } from "node:crypto";
import { route } from "../router.js";
import { q, one, tx, getSettings, HttpError, Q } from "../db.js";
import { body, Ctx } from "../http.js";
import { require } from "../auth.js";
import { audit } from "../audit.js";
import { post, userAcct, toKobo, balanceKobo } from "../ledger.js";
import { raiseAlert } from "../telegram.js";
import { maybeScan } from "../sla.js";
import { currentTable, getTiers, tierFor } from "../rates.js";

const FLOW = ["awaiting_deposit", "confirming", "screening", "credited", "paying", "paid"] as const;

/* ---------- trades ---------- */
route("GET", "/trades", async (ctx) => {
  require(ctx, "trades.read");
  await maybeScan();
  const sp = ctx.url.searchParams, stage = sp.get("stage"), term = (sp.get("q") || "").trim();
  return q(`select t.id, t.ref, t.asset, t.network, t.amount::float, t.usd_value::float, t.tier, t.rate_ngn, t.ngn_amount::float, t.stage,
      t.stage_times, t.risk_score, t.hold_reason, t.created_at, c.at_id, c.id customer_id
    from trades t join customers c on c.id = t.customer_id
    where ($1::text is null or t.stage = $1) and ($2 = '' or t.ref ilike '%'||$2||'%' or c.at_id ilike '%'||$2||'%' or t.tx_hash ilike '%'||$2||'%')
    order by t.created_at desc limit 200`, [stage || null, term]);
});

route("GET", "/trades/:id", async (ctx) => {
  require(ctx, "trades.read");
  const t = await one<any>(`select t.*, t.amount::float, t.usd_value::float, t.ngn_amount::float, c.at_id, c.legal_name, c.kyc_tier, c.status customer_status, c.autopilot
    from trades t join customers c on c.id = t.customer_id where t.id::text = $1 or t.ref = $1`, [ctx.params.id]);
  if (!t) throw new HttpError(404, "not_found");
  t.payouts = await q("select id, amount_ngn::float, fee_ngn::float, status, reason, bank, created_at, updated_at from payouts where trade_id = $1 order by created_at", [t.id]);
  t.ledger = await q("select txn_id, account, amount_kobo::text, memo, created_at from ledger_entries where ref_id = $1 or ref_id in (select id::text from payouts where trade_id = $1::uuid) order by id", [t.id]);
  return t;
});

/** Move a trade one stage forward (in production these come from chain/payout webhooks). */
route("POST", "/trades/:id/advance", async (ctx) => {
  const admin = require(ctx, "trades.ops");
  const s = await getSettings();
  const out = await tx(async (tq) => {
    const [t] = await tq<any>("select t.*, c.autopilot, c.default_bank, c.status cstatus, c.at_id from trades t join customers c on c.id = t.customer_id where t.id = $1 for update of t", [ctx.params.id]);
    if (!t) throw new HttpError(404, "not_found");
    if (t.cstatus === "frozen") throw new HttpError(409, "frozen", "Customer is frozen. Compliance must unfreeze first.");
    if (t.stage === "held") throw new HttpError(409, "held", "Release the hold first.");
    const i = FLOW.indexOf(t.stage);
    if (i < 0 || i === FLOW.length - 1) throw new HttpError(409, "final", "This trade can't move forward.");
    let next = FLOW[i + 1];
    const times = { ...t.stage_times, [next]: new Date().toISOString() };
    if (next === "credited") {
      await post(tq, [{ account: "house:inventory", kobo: -toKobo(Number(t.ngn_amount)) }, { account: userAcct(t.customer_id), kobo: toKobo(Number(t.ngn_amount)) }],
        `Sold ${t.amount} ${t.asset} @ ₦${t.rate_ngn}`, "trade", t.id);
      await referralProgress(tq, t.customer_id, Number(t.usd_value));
    }
    if (next === "paying") {
      const bank = t.default_bank || { bank: "Unknown", account: "—" };
      await createPayout(tq, ctx, t.customer_id, Number(t.ngn_amount) - Number(s.payout_fee_ngn), Number(s.payout_fee_ngn), bank, t.id, t.risk_score, s);
    }
    if (next === "paid") {
      const [p] = await tq<any>("select * from payouts where trade_id = $1 order by created_at desc limit 1", [t.id]);
      if (!p || p.status !== "sent") throw new HttpError(409, "payout_not_sent", p?.status === "pending_approval" ? "Payout is waiting for approval." : "No payout in flight.");
      await settlePayout(tq, p);
    }
    await tq("update trades set stage = $2, stage_times = $3, updated_at = now() where id = $1", [t.id, next, JSON.stringify(times)]);
    await audit(tq, ctx, "trade.advance", "trade", t.ref, { stage: t.stage }, { stage: next });
    return { t, next };
  });
  // autopilot: credited → paying straight away
  if (out.next === "credited" && out.t.autopilot) await autoPay(ctx, out.t.id);
  if (out.next === "credited" && Number(out.t.usd_value) >= Number(s.large_trade_usd))
    await raiseAlert("large_trade", "info", "Large trade", `${out.t.at_id} sold ${out.t.amount} ${out.t.asset} · ₦${Number(out.t.ngn_amount).toLocaleString()}`, out.t.ref);
  return { ok: true, stage: out.next };
});

async function autoPay(ctx: Ctx, tradeId: string) {
  const s = await getSettings();
  await tx(async (tq) => {
    const [t] = await tq<any>("select t.*, c.default_bank from trades t join customers c on c.id = t.customer_id where t.id = $1 for update of t", [tradeId]);
    if (t.stage !== "credited" || !t.default_bank) return;
    await createPayout(tq, ctx, t.customer_id, Number(t.ngn_amount) - Number(s.payout_fee_ngn), Number(s.payout_fee_ngn), t.default_bank, t.id, t.risk_score, s);
    await tq("update trades set stage = 'paying', stage_times = stage_times || jsonb_build_object('paying', now()::text) where id = $1", [t.id]);
    await audit(tq, null, "trade.autopilot", "trade", t.ref, { stage: "credited" }, { stage: "paying" });
  });
}

route("POST", "/trades/:id/hold", async (ctx) => {
  require(ctx, "trades.ops");
  const b = await body(ctx, z.object({ reason: z.string().trim().min(3).max(300) }));
  await tx(async (tq) => {
    const [t] = await tq<any>("select * from trades where id = $1 for update", [ctx.params.id]);
    if (!t) throw new HttpError(404, "not_found");
    if (["held", "paid", "failed"].includes(t.stage)) throw new HttpError(409, "cannot_hold");
    await tq("update trades set stage = 'held', hold_reason = $2, stage_times = stage_times || jsonb_build_object('held_from', $3::text, 'held', now()::text) where id = $1", [t.id, b.reason, t.stage]);
    await audit(tq, ctx, "trade.hold", "trade", t.ref, { stage: t.stage }, { stage: "held", reason: b.reason });
  });
  return { ok: true };
});

route("POST", "/trades/:id/release", async (ctx) => {
  require(ctx, "trades.ops");
  await tx(async (tq) => {
    const [t] = await tq<any>("select * from trades where id = $1 for update", [ctx.params.id]);
    if (!t || t.stage !== "held") throw new HttpError(409, "not_held");
    const back = t.stage_times.held_from || "confirming";
    await tq("update trades set stage = $2, hold_reason = null where id = $1", [t.id, back]);
    await audit(tq, ctx, "trade.release", "trade", t.ref, { stage: "held" }, { stage: back });
  });
  return { ok: true };
});

/* ---------- payouts ---------- */
async function createPayout(tq: Q, ctx: Ctx, customerId: string, amount: number, fee: number, bank: unknown, tradeId: string | null, risk: number, s: Record<string, any>) {
  const needsApproval = amount >= Number(s.payout_approval_ngn) || risk >= 30;
  const bal = await balanceKobo(userAcct(customerId), tq);
  if (bal < toKobo(amount + fee)) throw new HttpError(409, "insufficient_funds", "Customer balance is too low.");
  const [p] = await tq<any>(
    "insert into payouts(customer_id, trade_id, amount_ngn, fee_ngn, bank, status, idempotency_key) values ($1,$2,$3,$4,$5,$6,$7) returning *",
    [customerId, tradeId, amount, fee, JSON.stringify(bank), needsApproval ? "pending_approval" : "sent", randomUUID()]);
  // funds leave the customer balance when the payout is created (reserved); reversed if it fails or is rejected
  await post(tq, [
    { account: userAcct(customerId), kobo: -toKobo(amount + fee) },
    { account: "provider:payout", kobo: toKobo(amount) },
    { account: "house:fees", kobo: toKobo(fee) },
  ], `Payout to bank`, "payout", p.id);
  await audit(tq, ctx, "payout.created", "payout", p.id, null, { amount, fee, status: p.status });
  return p;
}

async function settlePayout(tq: Q, p: any) {
  await tq("update payouts set status = 'paid', updated_at = now(), provider_ref = coalesce(provider_ref, $2) where id = $1", [p.id, "SIM-" + p.id.slice(0, 8)]);
  await post(tq, [{ account: "provider:payout", kobo: -toKobo(Number(p.amount_ngn)) }, { account: "house:bank_out", kobo: toKobo(Number(p.amount_ngn)) }], "Bank confirmed payout", "payout", p.id);
  await tq("update settings set value = to_jsonb((value::text)::numeric - $1), updated_at = now() where key = 'float_ngn'", [Number(p.amount_ngn)]);
}

async function reversePayout(tq: Q, p: any, status: "failed" | "rejected", reason: string) {
  await tq("update payouts set status = $2, reason = $3, updated_at = now() where id = $1", [p.id, status, reason]);
  await post(tq, [
    { account: userAcct(p.customer_id), kobo: toKobo(Number(p.amount_ngn) + Number(p.fee_ngn)) },
    { account: "provider:payout", kobo: -toKobo(Number(p.amount_ngn)) },
    { account: "house:fees", kobo: -toKobo(Number(p.fee_ngn)) },
  ], `Payout ${status}: ${reason}`, "payout", p.id);
  if (p.trade_id) await tq("update trades set stage = 'credited' where id = $1 and stage = 'paying'", [p.trade_id]);
}

route("GET", "/payouts", async (ctx) => {
  require(ctx, "payouts.read");
  const st = ctx.url.searchParams.get("status");
  return q(`select p.id, p.amount_ngn::float, p.fee_ngn::float, p.status, p.reason, p.bank, p.created_at, p.updated_at, c.at_id, c.risk_score, t.ref trade_ref
    from payouts p join customers c on c.id = p.customer_id left join trades t on t.id = p.trade_id
    where ($1::text is null or p.status = $1) order by p.created_at desc limit 200`, [st || null]);
});

route("POST", "/payouts/:id/approve", async (ctx) => {
  require(ctx, "payouts.approve");
  await tx(async (tq) => {
    const [p] = await tq<any>("select * from payouts where id = $1 for update", [ctx.params.id]);
    if (!p || p.status !== "pending_approval") throw new HttpError(409, "not_pending");
    await tq("update payouts set status = 'sent', approved_by = $2, updated_at = now() where id = $1", [p.id, ctx.admin!.id]);
    await audit(tq, ctx, "payout.approved", "payout", p.id, { status: p.status }, { status: "sent" });
  });
  return { ok: true };
});

route("POST", "/payouts/:id/reject", async (ctx) => {
  require(ctx, "payouts.approve");
  const b = await body(ctx, z.object({ reason: z.string().trim().min(3).max(300) }));
  await tx(async (tq) => {
    const [p] = await tq<any>("select * from payouts where id = $1 for update", [ctx.params.id]);
    if (!p || p.status !== "pending_approval") throw new HttpError(409, "not_pending");
    await reversePayout(tq, p, "rejected", b.reason);
    await audit(tq, ctx, "payout.rejected", "payout", p.id, { status: p.status }, { status: "rejected", reason: b.reason });
  });
  return { ok: true };
});

/** Provider result (simulated here; a real provider webhook calls the same code). */
route("POST", "/payouts/:id/mark", async (ctx) => {
  require(ctx, "trades.ops");
  const b = await body(ctx, z.object({ result: z.enum(["paid", "failed"]), reason: z.string().max(300).optional() }));
  const p0 = await tx(async (tq) => {
    const [p] = await tq<any>("select * from payouts where id = $1 for update", [ctx.params.id]);
    if (!p || p.status !== "sent") throw new HttpError(409, "not_sent", "Only payouts in flight can be marked.");
    if (b.result === "paid") {
      await settlePayout(tq, p);
      if (p.trade_id) await tq("update trades set stage = 'paid', stage_times = stage_times || jsonb_build_object('paid', now()::text) where id = $1", [p.trade_id]);
    } else await reversePayout(tq, p, "failed", b.reason || "Provider failure");
    await audit(tq, ctx, `payout.${b.result}`, "payout", p.id, { status: "sent" }, { status: b.result, reason: b.reason });
    return p;
  });
  if (b.result === "failed") await raiseAlert("payout_failed", "critical", "Payout failed", `₦${Number(p0.amount_ngn).toLocaleString()} returned to the customer's wallet. ${b.reason || ""}`, p0.id);
  return { ok: true };
});

/* ---------- referrals: $0.50 once a verified referee reaches $100 ---------- */
async function referralProgress(tq: Q, customerId: string, usd: number) {
  const s = await getSettings(tq);
  const [r] = await tq<any>(`update referrals set volume_usd = volume_usd + $2 where referee_id = $1 and status = 'progress' returning *`, [customerId, usd]);
  if (!r || Number(r.volume_usd) < Number(s.referral_threshold_usd)) return;
  const [ref] = await tq<any>(`select ce.kyc_tier, ce.status from customers ce where ce.id = $1`, [customerId]);
  if (!ref || ref.kyc_tier < 1 || ref.status !== "active") return;
  const { table } = await currentTable(tq);
  const tiers = await getTiers(tq);
  const rate = table.USDT?.[tierFor(1, tiers).id] || 1300;
  const ngn = Math.floor(Number(s.referral_bonus_usd) * rate);
  await post(tq, [{ account: "expense:referrals", kobo: -toKobo(ngn) }, { account: userAcct(r.referrer_id), kobo: toKobo(ngn) }], "Referral bonus", "referral", r.id);
  await tq("update referrals set status = 'paid', paid_at = now() where id = $1", [r.id]);
}

/* ---------- demo data generator (only when settings.demo_mode is true) ---------- */
route("POST", "/demo/trade", async (ctx) => {
  require(ctx, "trades.ops");
  const s = await getSettings();
  if (!s.demo_mode) throw new HttpError(403, "demo_off", "Turn on demo mode in Settings first.");
  const c = await one<any>("select id from customers where status = 'active' and kyc_tier >= 1 order by random() limit 1");
  if (!c) throw new HttpError(409, "no_customers", "Run the seed script first.");
  const assets = ["USDT", "USDT", "USDT", "USDC", "BTC", "ETH", "SOL"], asset = assets[Math.floor(Math.random() * assets.length)];
  const usd = Math.round([50, 180, 420, 900, 2500, 6400, 12000][Math.floor(Math.random() * 7)] * (0.8 + Math.random() * 0.4));
  const tiers = await getTiers(); const { table } = await currentTable(); const tier = tierFor(usd, tiers); const rate = table[asset][tier.id];
  const ref = "IX-" + Math.floor(70000 + Math.random() * 29999);
  const net = (await one<any>("select networks from assets where code = $1", [asset])).networks[0];
  const t = await one<any>(`insert into trades(ref, customer_id, asset, network, amount, usd_value, tier, rate_ngn, ngn_amount, stage, stage_times)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'confirming', jsonb_build_object('awaiting_deposit', (now() - interval '2 minutes')::text, 'confirming', now()::text)) returning id, ref`,
    [ref, c.id, asset, net, asset.startsWith("USD") ? usd : +(usd / 1000).toFixed(4), usd, tier.id, rate, Math.floor(usd * rate)]);
  return t;
});
