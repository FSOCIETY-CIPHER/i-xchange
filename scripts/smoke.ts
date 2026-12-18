/* End-to-end smoke test against a throwaway database (ixchange_test).
   setup → login → rates (with two-person approval) → trade to paid → payout approval →
   KYC → freeze → chat → alerts → settings → invite → audit + ledger verify. */
import { execSync } from "node:child_process";
import assert from "node:assert/strict";

const DB = "ixchange_test";
execSync(`dropdb -h /tmp --if-exists ${DB} && createdb -h /tmp ${DB}`);
process.env.DATABASE_URL = `postgres:///${DB}?host=/tmp`;
process.env.SETUP_TOKEN = "smoke-token";
const { handle } = await import("../server/index.js");
const { closeDb, q } = await import("../server/db.js");

class Agent {
  cookie = "";
  async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { "x-ix": "1", "content-type": "application/json", cookie: this.cookie, ...extra };
    const res = await handle(new Request("http://t" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), path);
    const sc = res.headers.getSetCookie()[0]; if (sc) this.cookie = sc.split(";")[0];
    const data: any = await res.json();
    return { status: res.status, data };
  }
  async ok(method: string, path: string, body?: unknown) {
    const r = await this.call(method, path, body);
    assert.ok(r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  }
}
const step = (s: string) => console.log("  ✓ " + s);
const A = new Agent(), B = new Agent();

try {
  assert.equal((await A.call("GET", "/auth/state")).data.needsSetup, true);
  assert.equal((await A.call("POST", "/auth/setup", { token: "wrong-token", email: "a@x.ng", name: "Ada", password: "correct horse 42" })).status, 403);
  assert.equal((await A.call("POST", "/auth/setup", { token: "smoke-token", email: "a@x.ng", name: "Ada", password: "short" })).status, 422);
  await A.ok("POST", "/auth/setup", { token: "smoke-token", email: "a@x.ng", name: "Ada", password: "correct horse 42" });
  assert.equal((await A.call("POST", "/auth/setup", { token: "smoke-token", email: "b@x.ng", name: "Bo", password: "correct horse 42" })).status, 409);
  step("setup: bad token, weak password and second setup are refused");

  assert.equal((await new Agent().call("POST", "/auth/login", { email: "a@x.ng", password: "nope" }, { "x-ix": "" })).status, 403);
  assert.equal((await new Agent().call("GET", "/dashboard")).status, 401);
  const me = await A.ok("GET", "/auth/me"); assert.deepEqual(me.roles, ["super_admin"]);
  step("CSRF header required, anonymous blocked, session cookie works");

  // invite a second admin with the rates role
  const inv = await A.ok("POST", "/admins", { email: "b@x.ng", name: "Bola", roles: ["rates", "ops"] });
  const tok = inv.link.split("/invite/")[1];
  await B.ok("POST", "/auth/accept-invite", { token: tok, password: "another pass 77" });
  assert.equal((await new Agent().call("POST", "/auth/accept-invite", { token: tok, password: "another pass 77" })).status, 404);
  assert.equal((await B.call("GET", "/admins")).status, 403);
  assert.equal((await B.call("GET", "/kyc")).status, 403);
  step("invite → join, single-use link, roles enforced");

  for (let i = 0; i < 5; i++) await new Agent().call("POST", "/auth/login", { email: "a@x.ng", password: "bad" });
  assert.equal((await new Agent().call("POST", "/auth/login", { email: "a@x.ng", password: "correct horse 42" })).status, 429);
  await q("delete from login_attempts");
  step("login lockout after 5 failures");

  // rates
  const r0 = await A.ok("GET", "/rates");
  const cur = r0.published.table;
  const small = structuredClone(cur); small.USDT.t1 += 3;
  const p1 = await B.ok("POST", "/rates", { table: small, note: "small nudge", confirmBelowFloor: true });
  assert.equal(p1.status, "published");
  const big = structuredClone(small); big.USDT.t4 = Math.round(big.USDT.t4 * 0.97);
  const p2 = await B.ok("POST", "/rates", { table: big, confirmBelowFloor: true });
  assert.equal(p2.status, "pending");
  assert.equal((await B.call("POST", `/rates/${p2.id}/approve`)).status, 403);
  await A.ok("POST", `/rates/${p2.id}/approve`);
  const pub = await A.ok("GET", "/public/rates"); assert.equal(pub.rates.USDT.t4, big.USDT.t4);
  const sug = await A.ok("POST", "/rates/suggest"); assert.ok(sug.table.USDT.t1 > 0);
  const quote = await A.ok("GET", "/public/quote?asset=USDT&usd=1500"); assert.equal(quote.tier, "t3");
  step("rates: small change publishes, >1% needs a different approver, public + quote reflect it");

  // a customer + trade
  const [c] = await q<any>(`insert into customers(at_id, legal_name, kyc_tier, default_bank) values ('test.ix','Test Person',1,'{"bank":"GTBank","account":"0123456789"}') returning id`);
  const [t] = await q<any>(`insert into trades(ref, customer_id, asset, network, amount, usd_value, tier, rate_ngn, ngn_amount, stage_times)
    values ('IX-T1', $1, 'USDT', 'TRON', 6000, 6000, 't3', 1336, 8016000, jsonb_build_object('awaiting_deposit', now()::text)) returning id`, [c.id]);
  for (const st of ["confirming", "screening", "credited", "paying"]) assert.equal((await A.ok("POST", `/trades/${t.id}/advance`)).stage, st);
  const pend = await A.ok("GET", "/payouts?status=pending_approval"); assert.equal(pend.length, 1);
  assert.equal((await A.call("POST", `/trades/${t.id}/advance`)).status, 409);
  await B.ok("POST", `/payouts/${pend[0].id}/approve`);
  assert.equal((await A.ok("POST", `/trades/${t.id}/advance`)).stage, "paid");
  const tf = await A.ok("GET", `/trades/${t.id}`); assert.equal(tf.payouts[0].status, "paid");
  const file = await A.ok("GET", `/customers/${c.id}`); assert.equal(file.balance_ngn, 0);
  step("trade: deposit → credited → payout needs approval (> ₦5m) → paid; wallet nets to 0");

  // failed payout reverses into wallet
  const [t2] = await q<any>(`insert into trades(ref, customer_id, asset, network, amount, usd_value, tier, rate_ngn, ngn_amount, stage_times)
    values ('IX-T2', $1, 'USDT', 'TRON', 100, 100, 't1', 1320, 132000, '{}') returning id`, [c.id]);
  for (let i = 0; i < 4; i++) await A.ok("POST", `/trades/${t2.id}/advance`);
  const sent = (await A.ok("GET", "/payouts?status=sent"))[0];
  await A.ok("POST", `/payouts/${sent.id}/mark`, { result: "failed", reason: "Bank timeout" });
  assert.equal((await A.ok("GET", `/customers/${c.id}`)).balance_ngn, 132000);
  step("failed payout reverses: ₦132,000 back in the wallet, trade back to credited");

  // hold / freeze
  await A.ok("POST", `/trades/${t2.id}/hold`, { reason: "Checking source" });
  assert.equal((await A.call("POST", `/trades/${t2.id}/advance`)).status, 409);
  await A.ok("POST", `/trades/${t2.id}/release`);
  await A.ok("POST", `/customers/${c.id}/freeze`, { reason: "Law enforcement request" });
  assert.equal((await A.call("POST", `/trades/${t2.id}/advance`)).status, 409);
  await A.ok("POST", `/customers/${c.id}/unfreeze`, { reason: "Request closed" });
  const exp = await A.call("GET", `/customers/${c.id}/export`); assert.equal(exp.data.customer.at_id, "test.ix");
  step("hold/release, freeze blocks money movement, export works");

  // KYC
  const [k] = await q<any>("insert into kyc_cases(customer_id, type, target_tier) values ($1,'ADDRESS',2) returning id", [c.id]);
  assert.equal((await A.call("POST", `/kyc/${k.id}/reject`, {})).status, 422);
  await A.ok("POST", `/kyc/${k.id}/approve`, {});
  assert.equal((await A.ok("GET", `/customers/${c.id}`)).kyc_tier, 2);
  step("KYC approve raises tier; reject needs a reason");

  // chat
  const [ch] = await q<any>("insert into chats(customer_id, last_customer_at) values ($1, now() - interval '5 minutes') returning id", [c.id]);
  await q("insert into chat_messages(chat_id, sender, body) values ($1,'customer','hello?')", [ch.id]);
  assert.equal((await A.call("POST", `/chats/${ch.id}/messages`, { body: "Please send me your OTP to confirm" })).status, 422);
  await A.ok("POST", `/chats/${ch.id}/messages`, { body: "Hi! Looking at it now." });
  const chat = await A.ok("GET", `/chats/${ch.id}`); assert.equal(chat.messages.length, 2);
  step("chat reply works; asking for an OTP is blocked");

  // alerts + SLA
  await q("update settings set value = to_jsonb('2000-01-01'::timestamptz) where key = 'last_sla_scan'");
  await q("update trades set stage = 'confirming', stage_times = jsonb_build_object('confirming', (now() - interval '10 minutes')::text) where id = $1", [t2.id]);
  await A.ok("GET", "/dashboard");
  const al = await A.ok("GET", "/alerts?open=1"); assert.ok(al.some((a: any) => a.kind === "slow_credit"));
  const test = await A.ok("POST", "/alerts/test"); assert.equal(test.telegram, "not configured");
  await A.ok("POST", "/alerts/ack-all"); assert.equal((await A.ok("GET", "/alerts?open=1")).length, 0);
  step("SLA monitor raises slow-trade alert; ack works; Telegram reports not configured");

  // settings
  assert.equal((await B.call("PUT", "/settings", { sla_credit_sec: 120 })).status, 403);
  await A.ok("PUT", "/settings", { sla_credit_sec: 120 });
  assert.equal((await A.ok("GET", "/settings")).settings.sla_credit_sec, 120);
  step("settings: super admin only");

  // audit + ledger invariants
  const v = await A.ok("GET", "/audit/verify");
  assert.equal(v.chain.ok, true); assert.equal(v.ledger.ok, true); assert.ok(v.chain.rows > 10);
  await q("update audit_log set after = '{\"tampered\":true}' where id = 3");
  assert.equal(Number((await A.ok("GET", "/audit/verify")).chain.brokenAt), 3);
  step(`audit chain verifies (${v.chain.rows} rows) and detects tampering; ledger balances`);

  await A.ok("POST", "/auth/logout"); assert.equal((await A.call("GET", "/auth/me")).status, 401);
  step("logout revokes the session");
  console.log("\nAll smoke checks passed.");
} finally { await closeDb(); }
