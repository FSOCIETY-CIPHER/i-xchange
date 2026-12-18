import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { route } from "../router.js";
import { q, one, tx, HttpError } from "../db.js";
import { body } from "../http.js";
import { audit } from "../audit.js";
import {
  hashPassword, verifyPassword, passwordProblems, createSession, destroySession, assertNotLocked, recordAttempt,
  require, newTotpSecret, verifyTotp, sha256, permsFor,
} from "../auth.js";

const email = z.string().trim().toLowerCase().email().max(200);
const password = z.string().min(1).max(200);

route("GET", "/auth/state", async (ctx) => {
  const n = await one<{ n: number }>("select count(*)::int n from admins");
  return { needsSetup: (n?.n || 0) === 0, setupEnabled: !!process.env.SETUP_TOKEN, signedIn: !!ctx.admin };
}, true);

/* First admin only: needs SETUP_TOKEN from the server environment and no admins yet. */
route("POST", "/auth/setup", async (ctx) => {
  const b = await body(ctx, z.object({ token: z.string().min(1), email, name: z.string().trim().min(2).max(80), password }));
  const want = process.env.SETUP_TOKEN || "";
  const ok = want.length > 0 && b.token.length === want.length && timingSafeEqual(Buffer.from(b.token), Buffer.from(want));
  if (!ok) throw new HttpError(403, "bad_setup_token", "That setup token isn't right.");
  const p = passwordProblems(b.password); if (p) throw new HttpError(422, "weak_password", p);
  const hash = await hashPassword(b.password);
  const admin = await tx(async (tq) => {
    await tq("select pg_advisory_xact_lock(7310003)");
    const n = await tq<{ n: number }>("select count(*)::int n from admins");
    if (n[0].n > 0) throw new HttpError(409, "already_setup", "Setup is already done. Sign in instead.");
    const [a] = await tq<any>("insert into admins(email, name, password_hash, roles) values ($1,$2,$3,'{super_admin}') returning id, email, name", [b.email, b.name, hash]);
    await audit(tq, ctx, "admin.setup", "admin", a.id, null, { email: a.email, roles: ["super_admin"] }, `${a.name} <${a.email}>`);
    return a;
  });
  await createSession(ctx, admin.id);
  return { ok: true };
}, true);

route("POST", "/auth/login", async (ctx) => {
  const b = await body(ctx, z.object({ email, password, totp: z.string().trim().max(8).optional() }));
  await assertNotLocked(b.email, ctx.ip);
  const a = await one<any>("select * from admins where email = $1 and not disabled", [b.email]);
  const good = a ? await verifyPassword(b.password, a.password_hash) : (await hashPassword("x"), false); // equal timing
  if (!good) { await recordAttempt(b.email, ctx.ip, false); throw new HttpError(401, "bad_credentials", "Email or password is wrong."); }
  if (a.totp_enabled) {
    if (!b.totp) throw new HttpError(401, "totp_required", "Enter the 6-digit code from your authenticator app.");
    if (!verifyTotp(a.totp_secret, b.totp)) { await recordAttempt(b.email, ctx.ip, false); throw new HttpError(401, "bad_totp", "That code isn't right."); }
  }
  await recordAttempt(b.email, ctx.ip, true);
  await createSession(ctx, a.id);
  await tx((tq) => audit(tq, null, "admin.login", "admin", a.id, null, { ip: ctx.ip }, `${a.name} <${a.email}>`));
  return { ok: true };
}, true);

route("POST", "/auth/logout", async (ctx) => { await destroySession(ctx); return { ok: true }; }, true);

route("GET", "/auth/me", async (ctx) => {
  const a = require(ctx);
  const row = await one<any>("select totp_enabled, telegram_user_id from admins where id = $1", [a.id]);
  return { id: a.id, email: a.email, name: a.name, roles: a.roles, perms: [...permsFor(a.roles)], totpEnabled: row.totp_enabled, telegramLinked: !!row.telegram_user_id };
}, true);

route("POST", "/auth/password", async (ctx) => {
  const a = require(ctx);
  const b = await body(ctx, z.object({ current: password, next: password }));
  const row = await one<any>("select password_hash from admins where id = $1", [a.id]);
  if (!(await verifyPassword(b.current, row.password_hash))) throw new HttpError(401, "bad_credentials", "Current password is wrong.");
  const p = passwordProblems(b.next); if (p) throw new HttpError(422, "weak_password", p);
  await q("update admins set password_hash = $2 where id = $1", [a.id, await hashPassword(b.next)]);
  await q("update sessions set revoked_at = now() where admin_id = $1 and id <> $2 and revoked_at is null", [a.id, a.sessionId]);
  await tx((tq) => audit(tq, ctx, "admin.password_changed", "admin", a.id));
  return { ok: true };
});

route("POST", "/auth/totp/setup", async (ctx) => {
  const a = require(ctx);
  const secret = newTotpSecret();
  await q("update admins set totp_secret = $2 where id = $1 and not totp_enabled", [a.id, secret]);
  const label = encodeURIComponent(`iXchange:${a.email}`);
  return { secret, otpauth: `otpauth://totp/${label}?secret=${secret}&issuer=iXchange&digits=6&period=30` };
});

route("POST", "/auth/totp/enable", async (ctx) => {
  const a = require(ctx);
  const b = await body(ctx, z.object({ code: z.string().trim().min(6).max(8) }));
  const row = await one<any>("select totp_secret, totp_enabled from admins where id = $1", [a.id]);
  if (row.totp_enabled) return { ok: true };
  if (!row.totp_secret || !verifyTotp(row.totp_secret, b.code)) throw new HttpError(422, "bad_totp", "That code isn't right. Check your phone's clock.");
  await q("update admins set totp_enabled = true where id = $1", [a.id]);
  await tx((tq) => audit(tq, ctx, "admin.totp_enabled", "admin", a.id));
  return { ok: true };
});

route("GET", "/auth/invite/:token", async (ctx) => {
  const inv = await one<any>("select email, name, roles from invites where token_hash = $1 and used_at is null and expires_at > now()", [sha256(ctx.params.token)]);
  if (!inv) throw new HttpError(404, "invite_invalid", "This invite has expired or was already used.");
  return inv;
}, true);

route("POST", "/auth/accept-invite", async (ctx) => {
  const b = await body(ctx, z.object({ token: z.string().min(10), password }));
  const p = passwordProblems(b.password); if (p) throw new HttpError(422, "weak_password", p);
  const hash = await hashPassword(b.password);
  const admin = await tx(async (tq) => {
    const [inv] = await tq<any>("update invites set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning *", [sha256(b.token)]);
    if (!inv) throw new HttpError(404, "invite_invalid", "This invite has expired or was already used.");
    const exists = await tq("select 1 from admins where email = $1", [inv.email]);
    if (exists.length) throw new HttpError(409, "exists", "An admin with this email already exists.");
    const [a] = await tq<any>("insert into admins(email, name, password_hash, roles) values ($1,$2,$3,$4) returning id, email, name", [inv.email, inv.name, hash, inv.roles]);
    await audit(tq, null, "admin.joined", "admin", a.id, null, { email: a.email, roles: inv.roles }, `${a.name} <${a.email}>`);
    return a;
  });
  await createSession(ctx, admin.id);
  return { ok: true };
}, true);
