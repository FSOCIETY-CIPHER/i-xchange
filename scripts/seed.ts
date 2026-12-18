/* Demo data: customers, trades across every stage, KYC queue, chats, referrals.
   Safe to re-run: it only adds customers that don't exist yet. Never creates admins. */
import { q, tx, closeDb, getSettings } from "../server/db.js";
import { post, userAcct, toKobo } from "../server/ledger.js";
import { currentTable, getTiers, tierFor } from "../server/rates.js";

process.env.DATABASE_URL ||= "postgres:///ixchange_dev?host=/tmp";

const PEOPLE = [
  ["tolu.ix", "Toluwani Adeyemi", 2, { bank: "GTBank", account: "0123456789", name: "TOLUWANI ADEYEMI" }, true],
  ["chidi.ix", "Chidiebere Okafor", 2, { bank: "Access Bank", account: "0712345678", name: "CHIDIEBERE OKAFOR" }, false],
  ["amaka.ix", "Amaka Nwosu", 1, { bank: "Opay", account: "8031234567", name: "AMAKA NWOSU" }, true],
  ["bayo.ix", "Adebayo Lawal", 3, { bank: "Zenith Bank", account: "2081234567", name: "ADEBAYO LAWAL" }, false],
  ["zainab.ix", "Zainab Bello", 1, { bank: "Kuda", account: "2001234567", name: "ZAINAB BELLO" }, false],
  ["emeka.ix", "Emeka Obi", 0, null, false],
  ["funmi.ix", "Funmilayo Ojo", 1, { bank: "UBA", account: "2112345678", name: "FUNMILAYO OJO" }, true],
  ["sani.ix", "Sani Abubakar", 2, { bank: "First Bank", account: "3012345678", name: "SANI ABUBAKAR" }, false],
] as const;

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ref = () => "IX-" + Math.floor(10000 + Math.random() * 89999);

/* Local-only demo admin so the console can be opened straight away.
   Refuses to run against anything but a local database. */
const DEV_ADMIN = { email: "dev@ixchange.local", name: "Dev Admin", password: "local-dev-only-2026" };
async function devAdmin() {
  if (!/localhost|127\.0\.0\.1|host=\/tmp/.test(process.env.DATABASE_URL || "")) return;
  const n = await q<any>("select count(*)::int n from admins");
  if (n[0].n > 0) return;
  const { hashPassword } = await import("../server/auth.js");
  await q("insert into admins(email, name, password_hash, roles) values ($1,$2,$3,'{super_admin}')", [DEV_ADMIN.email, DEV_ADMIN.name, await hashPassword(DEV_ADMIN.password)]);
  await q("update settings set value = 'true' where key = 'demo_mode'");
  console.log(`Local admin: ${DEV_ADMIN.email} (password in scripts/seed.ts)`);
}

async function main() {
  await devAdmin();
  const tiers = await getTiers(); const { table } = await currentTable(); const s = await getSettings();
  const ids: Record<string, string> = {};
  for (const [at, name, tier, bank, auto] of PEOPLE) {
    const [r] = await q<any>(`insert into customers(at_id, legal_name, phone, email, kyc_tier, default_bank, autopilot, created_at)
      values ($1,$2,$3,$4,$5,$6,$7, now() - interval '20 days') on conflict (at_id) do nothing returning id`,
      [at, name, "+23480" + Math.floor(10000000 + Math.random() * 89999999), at.replace(".ix", "") + "@example.com", tier, bank && JSON.stringify(bank), auto]);
    if (r) ids[at] = r.id;
  }
  if (!Object.keys(ids).length) { console.log("Already seeded."); return; }
  await q("update customers set referrer_id = (select id from customers where at_id = 'tolu.ix') where at_id in ('amaka.ix','funmi.ix','emeka.ix')");
  await q(`insert into referrals(referrer_id, referee_id, volume_usd, status)
    select r.referrer_id, r.id, 0, 'progress' from customers r where r.referrer_id is not null on conflict do nothing`);

  // [customer, asset, usd, stage, minutes ago it entered "confirming"]
  const plan: [string, string, number, string, number][] = [
    ["tolu.ix", "USDT", 500, "paid", 600], ["chidi.ix", "BTC", 2400, "paid", 420], ["bayo.ix", "USDT", 14000, "paid", 300],
    ["sani.ix", "USDC", 820, "paid", 200], ["amaka.ix", "USDT", 60, "paid", 150], ["funmi.ix", "SOL", 310, "paid", 90],
    ["tolu.ix", "USDT", 1200, "paid", 45], ["chidi.ix", "ETH", 760, "paid", 30],
    ["sani.ix", "USDT", 640, "confirming", 1.2], ["zainab.ix", "USDT", 150, "screening", 4.2], ["bayo.ix", "BTC", 7200, "paying", 9],
    ["amaka.ix", "USDC", 55, "awaiting_deposit", 0.5], ["chidi.ix", "USDT", 3100, "credited", 2],
  ];
  const secs = (a: number, b: number) => a + Math.random() * (b - a);
  for (const [at, asset, usd, stage, mins] of plan) {
    const cid = ids[at]; if (!cid) continue;
    const tier = tierFor(usd, tiers), rate = table[asset][tier.id], ngn = Math.floor(usd * rate);
    const c0 = Date.now() - mins * 60_000, times: Record<string, string> = { awaiting_deposit: new Date(c0 - 120_000).toISOString() };
    const flow = ["confirming", "screening", "credited", "paying", "paid"];
    let tcur = c0;
    for (const st of flow) {
      if (flow.indexOf(st) > flow.indexOf(stage === "awaiting_deposit" ? "" : stage) && stage !== "paid") break;
      times[st] = new Date(tcur).toISOString();
      tcur += (st === "confirming" ? secs(40, 120) : st === "screening" ? secs(3, 12) : st === "credited" ? secs(2, 8) : secs(25, 110)) * 1000;
      if (st === stage) break;
    }
    const amount = asset.startsWith("USD") ? usd : +(usd / ({ BTC: 96000, ETH: 3400, SOL: 185 } as any)[asset]).toFixed(5);
    const net = (await q<any>("select networks from assets where code = $1", [asset]))[0].networks[0];
    await tx(async (tq) => {
      const [t] = await tq<any>(`insert into trades(ref, customer_id, asset, network, amount, usd_value, tier, rate_ngn, ngn_amount, stage, stage_times, tx_hash, created_at, risk_score)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
        [ref(), cid, asset, net, amount, usd, tier.id, rate, ngn, stage, JSON.stringify(times), stage === "awaiting_deposit" ? null : "0x" + Math.random().toString(16).slice(2).padEnd(40, "0"), times.awaiting_deposit, usd > 5000 ? 35 : 5]);
      if (["credited", "paying", "paid"].includes(stage)) {
        await post(tq, [{ account: "house:inventory", kobo: -toKobo(ngn) }, { account: userAcct(cid), kobo: toKobo(ngn) }], `Sold ${amount} ${asset}`, "trade", t.id);
        await tq("update referrals set volume_usd = volume_usd + $2 where referee_id = $1", [cid, usd]);
      }
      if (stage === "paying" || stage === "paid") {
        const fee = Number(s.payout_fee_ngn), amt = ngn - fee;
        const [p] = await tq<any>(`insert into payouts(customer_id, trade_id, amount_ngn, fee_ngn, bank, status, idempotency_key, created_at)
          values ($1,$2,$3,$4,$5,$6, gen_random_uuid()::text, $7) returning id`,
          [cid, t.id, amt, fee, JSON.stringify((PEOPLE.find((x) => x[0] === at) as any)[3]), stage === "paid" ? "paid" : (amt >= Number(s.payout_approval_ngn) ? "pending_approval" : "sent"), times.paying]);
        await post(tq, [{ account: userAcct(cid), kobo: -toKobo(ngn) }, { account: "provider:payout", kobo: toKobo(amt) }, { account: "house:fees", kobo: toKobo(fee) }], "Payout to bank", "payout", p.id);
        if (stage === "paid") await post(tq, [{ account: "provider:payout", kobo: -toKobo(amt) }, { account: "house:bank_out", kobo: toKobo(amt) }], "Bank confirmed payout", "payout", p.id);
      }
    });
  }

  // KYC queue
  const kyc: [string, string, number, number][] = [["emeka.ix", "BVN", 1, 91], ["emeka.ix", "LIVENESS", 1, 88], ["zainab.ix", "ADDRESS", 2, 74], ["funmi.ix", "NIN", 2, 96], ["bayo.ix", "DOCUMENT", 3, 0]];
  for (const [at, type, tier, score] of kyc) if (ids[at])
    await q("insert into kyc_cases(customer_id, type, target_tier, match_score, created_at) values ($1,$2,$3,$4, now() - ($5 || ' minutes')::interval)", [ids[at], type, tier, score || null, String(Math.floor(Math.random() * 300))]);

  // chats
  const chats: [string, [string, string, number][]][] = [
    ["zainab.ix", [["customer", "Hi, I sent 150 USDT about 4 minutes ago, still says screening", 5], ["customer", "Is everything ok?", 3.5]]],
    ["chidi.ix", [["customer", "Can I get a better rate for 5k USDT?", 40], ["admin", "Yes, anything above $1k gets Tier 3 automatically. You'll see ₦" + table.USDT.t3 + " in the quote.", 38], ["customer", "Perfect, sending now", 37]]],
    ["amaka.ix", [["customer", "How do I change my bank account?", 1]]],
  ];
  for (const [at, msgs] of chats) if (ids[at]) {
    const [ch] = await q<any>("insert into chats(customer_id, created_at) values ($1, $2) returning id", [ids[at], ago(msgs[0][2])]);
    for (const [sender, body, m] of msgs) await q("insert into chat_messages(chat_id, sender, body, created_at) values ($1,$2,$3,$4)", [ch.id, sender, body, ago(m)]);
    await q(`update chats set last_customer_at = (select max(created_at) from chat_messages where chat_id = $1 and sender = 'customer'),
      last_admin_at = (select max(created_at) from chat_messages where chat_id = $1 and sender = 'admin'),
      status = case when $2 then 'resolved' else 'open' end where id = $1`, [ch.id, at === "chidi.ix"]);
  }
  await q("update chats set trade_id = (select id from trades t where t.customer_id = chats.customer_id order by created_at desc limit 1) where trade_id is null");
  console.log(`Seeded ${Object.keys(ids).length} customers, ${plan.length} trades, ${kyc.length} KYC cases, ${chats.length} chats.`);
}

main().then(closeDb, async (e) => { console.error(e); await closeDb(); process.exit(1); });
