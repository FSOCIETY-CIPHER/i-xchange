import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { route } from "../router.js";
import { q, one, tx, getSettings, dbConfigured, HttpError, DEFAULT_SETTINGS } from "../db.js";
import { body, json } from "../http.js";
import { require, sha256, token, ROLES } from "../auth.js";
import { audit, verifyChain } from "../audit.js";
import { raiseAlert, telegramConfigured, handleTelegramUpdate } from "../telegram.js";
import { currentTable, getTiers, quote } from "../rates.js";
import { scan } from "../sla.js";
import { checkInvariant } from "../ledger.js";

const safeEq = (a: string, b: string) => a.length === b.length && a.length > 0 && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/* ---------- public ---------- */
route("GET", "/health", async () => {
  if (!dbConfigured()) return { ok: true, db: "not_configured" };
  await q("select 1");
  return { ok: true, db: "up", telegram: telegramConfigured() };
}, true);

route("GET", "/public/rates", async () => {
  const [{ version, table }, tiers, assets] = await Promise.all([currentTable(), getTiers(), q<any>("select code, name, networks, min_usd::float, paused from assets where enabled order by sort")]);
  return json({ version: version?.id, publishedAt: version?.decided_at, tiers, assets, rates: table }, 200, { "cache-control": "public, max-age=15, s-maxage=30, stale-while-revalidate=60" });
}, true);

route("GET", "/public/quote", async (ctx) => {
  const asset = (ctx.url.searchParams.get("asset") || "").toUpperCase(), usd = Number(ctx.url.searchParams.get("usd"));
  if (!asset || !(usd > 0) || usd > 10_000_000) throw new HttpError(422, "invalid_input");
  const r: any = await quote(asset, usd);
  if (r.error) throw new HttpError(409, r.error, r.error === "paused" ? "Quotes for this coin are paused for a moment." : r.error, r);
  return r;
}, true);

/* ---------- alerts ---------- */
route("GET", "/alerts", async (ctx) => {
  require(ctx, "alerts.read");
  const open = ctx.url.searchParams.get("open") === "1";
  return q(`select al.*, a.name acked_by_name from alerts al left join admins a on a.id = al.acked_by
    where ($1 = false or al.acked_at is null) order by al.created_at desc limit 200`, [open]);
});
route("POST", "/alerts/:id/ack", async (ctx) => {
  require(ctx, "alerts.ack");
  await q("update alerts set acked_by = $2, acked_via = 'admin', acked_at = now() where id = $1 and acked_at is null", [Number(ctx.params.id), ctx.admin!.id]);
  return { ok: true };
});
route("POST", "/alerts/ack-all", async (ctx) => {
  require(ctx, "alerts.ack");
  const r = await q("update alerts set acked_by = $1, acked_via = 'admin', acked_at = now() where acked_at is null returning id", [ctx.admin!.id]);
  return { ok: true, count: r.length };
});
route("POST", "/alerts/test", async (ctx) => {
  const a = require(ctx, "alerts.ack");
  const id = await raiseAlert("test", "info", "Test alert", `Sent from the admin console by ${a.name}`);
  const row = await one<any>("select telegram_sent, telegram_error from alerts where id = $1", [id]);
  return { id, telegram: row.telegram_sent ? "sent" : row.telegram_error };
});

/* ---------- audit ---------- */
route("GET", "/audit", async (ctx) => {
  require(ctx, "audit.read");
  const term = (ctx.url.searchParams.get("q") || "").trim();
  return q(`select id, actor_label, action, entity, entity_id, before, after, ip, at, hash from audit_log
    where ($1 = '' or action ilike '%'||$1||'%' or entity_id ilike '%'||$1||'%' or actor_label ilike '%'||$1||'%')
    order by id desc limit 300`, [term]);
});
route("GET", "/audit/verify", async (ctx) => {
  require(ctx, "audit.read");
  const [chain, ledger] = await Promise.all([verifyChain(), checkInvariant()]);
  return { chain, ledger: { ok: ledger.length === 0, unbalanced: ledger.map((r) => r.txn_id) } };
});

/* ---------- settings ---------- */
const settingsSchema = z.object({
  spread_floor: z.number().min(0).max(0.2), spread_ceiling: z.number().min(0).max(0.3),
  approval_change_pct: z.number().min(0).max(50), market_pause_pct: z.number().min(0.1).max(50),
  target_spread: z.object({ t1: z.number().min(0).max(0.2), t2: z.number().min(0).max(0.2), t3: z.number().min(0).max(0.2), t4: z.number().min(0).max(0.2) }),
  payout_approval_ngn: z.number().int().min(0), payout_fee_ngn: z.number().int().min(0).max(10_000),
  sla_credit_sec: z.number().int().min(30).max(3600), sla_payout_sec: z.number().int().min(30).max(3600), chat_reply_sec: z.number().int().min(30).max(3600),
  float_ngn: z.number().min(0), float_alert_ngn: z.number().min(0), large_trade_usd: z.number().min(0),
  referral_bonus_usd: z.number().min(0).max(10), referral_threshold_usd: z.number().min(1).max(10_000),
  demo_mode: z.boolean(),
}).partial();

route("GET", "/settings", async (ctx) => {
  require(ctx, "dashboard.read");
  const s = await getSettings();
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) out[k] = s[k];
  return { settings: out, integrations: { telegram: telegramConfigured(), coingeckoKey: !!process.env.COINGECKO_API_KEY, cron: !!process.env.CRON_SECRET } };
});
route("PUT", "/settings", async (ctx) => {
  require(ctx, "*");
  const b = await body(ctx, settingsSchema);
  await tx(async (tq) => {
    const before = await getSettings(tq);
    for (const [k, v] of Object.entries(b)) await tq("insert into settings(key, value, updated_at) values ($1,$2,now()) on conflict (key) do update set value = $2, updated_at = now()", [k, JSON.stringify(v)]);
    const prev: Record<string, unknown> = {}; for (const k of Object.keys(b)) prev[k] = before[k];
    await audit(tq, ctx, "settings.update", "settings", null, prev, b);
  });
  return { ok: true };
});

/* ---------- admins ---------- */
const roleList = z.array(z.enum(ROLES)).min(1);
route("GET", "/admins", async (ctx) => {
  require(ctx, "*");
  const admins = await q("select id, email, name, roles, totp_enabled, telegram_user_id::text, disabled, created_at, last_login_at from admins order by created_at");
  const invites = await q("select id, email, name, roles, expires_at from invites where used_at is null and expires_at > now() order by expires_at desc");
  return { admins, invites, roles: ROLES };
});
route("POST", "/admins", async (ctx) => {
  require(ctx, "*");
  const b = await body(ctx, z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().min(2).max(80), roles: roleList }));
  if (await one("select 1 from admins where email = $1", [b.email])) throw new HttpError(409, "exists", "That person is already an admin.");
  const t = token();
  await tx(async (tq) => {
    const [inv] = await tq<any>("insert into invites(email, name, roles, token_hash, invited_by, expires_at) values ($1,$2,$3,$4,$5, now() + interval '48 hours') returning id", [b.email, b.name, b.roles, sha256(t), ctx.admin!.id]);
    await audit(tq, ctx, "admin.invited", "invite", inv.id, null, { email: b.email, roles: b.roles });
  });
  const origin = process.env.PUBLIC_BASE_URL || ctx.url.origin;
  return { link: `${origin}/admin#/invite/${t}`, expiresInHours: 48 };
});
route("POST", "/admins/:id/update", async (ctx) => {
  require(ctx, "*");
  const b = await body(ctx, z.object({ roles: roleList.optional(), disabled: z.boolean().optional(), telegramUserId: z.string().regex(/^\d{4,15}$/).nullable().optional() }));
  if (ctx.params.id === ctx.admin!.id && (b.disabled || (b.roles && !b.roles.includes("super_admin"))))
    throw new HttpError(409, "self_lockout", "You can't remove your own super admin access.");
  await tx(async (tq) => {
    const [before] = await tq<any>("select roles, disabled, telegram_user_id::text from admins where id = $1", [ctx.params.id]);
    if (!before) throw new HttpError(404, "not_found");
    await tq(`update admins set roles = coalesce($2, roles), disabled = coalesce($3, disabled),
      telegram_user_id = case when $5 then $4::bigint else telegram_user_id end where id = $1`,
      [ctx.params.id, b.roles || null, b.disabled ?? null, b.telegramUserId ?? null, b.telegramUserId !== undefined]);
    if (b.disabled) await tq("update sessions set revoked_at = now() where admin_id = $1 and revoked_at is null", [ctx.params.id]);
    await audit(tq, ctx, "admin.update", "admin", ctx.params.id, before, b);
  });
  return { ok: true };
});
route("DELETE", "/invites/:id", async (ctx) => {
  require(ctx, "*");
  await q("update invites set expires_at = now() where id = $1", [ctx.params.id]);
  return { ok: true };
});

/* ---------- integrations ---------- */
route("POST", "/telegram/webhook", async (ctx) => {
  const want = process.env.TELEGRAM_WEBHOOK_SECRET || "";
  if (!safeEq(ctx.req.headers.get("x-telegram-bot-api-secret-token") || "", want)) throw new HttpError(401, "bad_secret");
  await handleTelegramUpdate(await ctx.req.json().catch(() => ({})));
  return { ok: true };
}, true);

route("GET", "/cron/daily", async (ctx) => {
  const auth = ctx.req.headers.get("authorization") || "";
  if (!safeEq(auth, `Bearer ${process.env.CRON_SECRET || ""}`)) throw new HttpError(401, "bad_secret");
  await scan();
  const [d] = await q<any>(`select count(*)::int n, coalesce(sum(usd_value),0)::float usd, coalesce(sum(ngn_amount),0)::float ngn,
      percentile_cont(.5) within group (order by extract(epoch from (stage_times->>'paid')::timestamptz - (stage_times->>'confirming')::timestamptz)) p50
    from trades where stage = 'paid' and created_at > now() - interval '1 day'`);
  const open = await one<any>("select count(*)::int n from alerts where acked_at is null");
  await raiseAlert("daily_summary", "info", "Daily summary",
    `${d.n} trades paid · $${Math.round(d.usd).toLocaleString()} · ₦${Math.round(d.ngn).toLocaleString()} · median ${d.p50 ? Math.round(d.p50) + "s" : "—"} deposit→paid · ${open.n} open alerts`);
  await q("delete from sessions where expires_at < now() - interval '7 days'");
  return { ok: true };
}, true);
