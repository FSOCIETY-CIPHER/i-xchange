import { createHash, createHmac, randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { q, one, HttpError } from "./db.js";
import { Ctx, AdminCtx, cookies, isProd } from "./http.js";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/* ---------- passwords: scrypt, per-user salt, versioned string ---------- */
export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}
export async function verifyPassword(pw: string, stored: string) {
  const [alg, N, r, p, s, k] = stored.split("$");
  if (alg !== "scrypt") return false;
  const key = await scrypt(pw, Buffer.from(s, "base64"), 64, { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  const want = Buffer.from(k, "base64");
  return want.length === key.length && timingSafeEqual(want, key);
}
export function passwordProblems(pw: string) {
  if (pw.length < 12) return "Use at least 12 characters.";
  if (!/[a-z]/i.test(pw) || !/\d/.test(pw)) return "Use letters and numbers.";
  return null;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const token = (n = 32) => randomBytes(n).toString("base64url");

/* ---------- roles → permissions ---------- */
export const ROLES = ["super_admin", "rates", "ops", "compliance", "support"] as const;
const PERMS: Record<string, string[]> = {
  rates: ["rates.read", "rates.write", "rates.approve", "market.read", "assets.pause"],
  ops: ["trades.read", "trades.ops", "payouts.read", "payouts.approve", "alerts.read", "alerts.ack", "customers.read", "market.read", "rates.read"],
  compliance: ["kyc.read", "kyc.review", "customers.read", "customers.freeze", "customers.export", "audit.read", "trades.read", "trades.ops", "alerts.read", "alerts.ack"],
  support: ["chats.read", "chats.write", "customers.read", "trades.read"],
};
const BASE = ["dashboard.read", "me"];
export function permsFor(roles: string[]) {
  if (roles.includes("super_admin")) return new Set(["*"]);
  return new Set([...BASE, ...roles.flatMap((r) => PERMS[r] || [])]);
}
export function can(admin: AdminCtx | undefined, perm: string) {
  return !!admin && (admin.perms.has("*") || admin.perms.has(perm));
}
export function require(ctx: Ctx, perm?: string) {
  if (!ctx.admin) throw new HttpError(401, "unauthenticated", "Please sign in.");
  if (perm && !can(ctx.admin, perm)) throw new HttpError(403, "forbidden", "Your role can't do this.");
  return ctx.admin;
}

/* ---------- sessions: random token in an HttpOnly cookie, only its hash stored ---------- */
const COOKIE = "ix_session";
const IDLE_MS = 12 * 3600 * 1000;

export async function createSession(ctx: Ctx, adminId: string) {
  const t = token();
  await q("insert into sessions(admin_id, token_hash, ip, user_agent, expires_at) values ($1,$2,$3,$4, now() + interval '12 hours')",
    [adminId, sha256(t), ctx.ip, (ctx.req.headers.get("user-agent") || "").slice(0, 200)]);
  await q("update admins set last_login_at = now() where id = $1", [adminId]);
  ctx.setCookie.push(`${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${IDLE_MS / 1000}${isProd() ? "; Secure" : ""}`);
}

export async function loadSession(ctx: Ctx) {
  const t = cookies(ctx.req)[COOKIE];
  if (!t) return;
  const row = await one<any>(
    `select s.id sid, s.last_seen_at, a.id, a.email, a.name, a.roles from sessions s join admins a on a.id = s.admin_id
     where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and not a.disabled`, [sha256(t)]);
  if (!row) return;
  // sliding expiry, at most one write a minute
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000)
    await q("update sessions set last_seen_at = now(), expires_at = now() + interval '12 hours' where id = $1", [row.sid]);
  ctx.admin = { id: row.id, email: row.email, name: row.name, roles: row.roles, sessionId: row.sid, perms: permsFor(row.roles) };
}

export async function destroySession(ctx: Ctx) {
  if (ctx.admin) await q("update sessions set revoked_at = now() where id = $1", [ctx.admin.sessionId]);
  ctx.setCookie.push(`${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isProd() ? "; Secure" : ""}`);
}

/* ---------- login throttling: 5 failures / 15 min per email or IP ---------- */
export async function assertNotLocked(email: string, ip: string) {
  const r = await one<{ n: number }>(
    "select count(*)::int n from login_attempts where not ok and at > now() - interval '15 minutes' and (email = $1 or ip = $2)", [email, ip]);
  if ((r?.n || 0) >= 5) throw new HttpError(429, "locked", "Too many attempts. Try again in 15 minutes.");
}
export async function recordAttempt(email: string, ip: string, ok: boolean) {
  await q("insert into login_attempts(email, ip, ok) values ($1,$2,$3)", [email, ip, ok]);
  await q("delete from login_attempts where at < now() - interval '1 day'");
}

/* ---------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ---------- */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function newTotpSecret() {
  const bytes = randomBytes(20); let bits = "", out = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function b32decode(s: string) {
  let bits = ""; for (const c of s.replace(/=+$/, "").toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, "0");
  const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totpCode(secret: string, t = Date.now(), step = 0) {
  const counter = Math.floor(t / 30000) + step, buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", b32decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}
export function verifyTotp(secret: string, code: string) {
  return [-1, 0, 1].some((s) => totpCode(secret, Date.now(), s) === String(code).trim());
}
