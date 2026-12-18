import { q, one, getSettings } from "./db.js";
import { raiseAlert } from "./telegram.js";
import { getMarket } from "./market.js";
import { currentTable } from "./rates.js";

/* SLA monitor. Runs opportunistically on admin reads (throttled to once per
   30 s across all instances via an atomic claim) and from the daily cron.
   Each breach alerts once. */
export async function maybeScan() {
  const claimed = await q(
    `insert into settings(key, value) values ('last_sla_scan', to_jsonb(now()))
     on conflict (key) do update set value = to_jsonb(now()), updated_at = now()
     where (settings.value #>> '{}')::timestamptz < now() - interval '30 seconds'
     returning key`);
  if (claimed.length) await scan();
}

const mins = (sec: number) => `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, "0")}s`;

export async function scan() {
  const s = await getSettings();

  // 1. deposit → credit over SLA
  const slowCredit = await q<any>(
    `select t.id, t.ref, t.asset, t.amount, t.stage, c.at_id,
            extract(epoch from now() - (t.stage_times->>'confirming')::timestamptz) secs
     from trades t join customers c on c.id = t.customer_id
     where t.stage in ('confirming','screening') and t.stage_times ? 'confirming'
       and not (t.sla_alerted ? 'credit')
       and now() - (t.stage_times->>'confirming')::timestamptz > make_interval(secs => $1)`, [s.sla_credit_sec]);
  for (const t of slowCredit) {
    await raiseAlert("slow_credit", "critical", `Slow trade ${t.ref}`, `${t.at_id} · ${t.amount} ${t.asset} stuck at "${t.stage}" for ${mins(t.secs)}`, t.ref);
    await q("update trades set sla_alerted = sla_alerted || '{\"credit\":true}' where id = $1", [t.id]);
  }

  // 2. credit → paid over SLA
  const slowPay = await q<any>(
    `select t.id, t.ref, t.ngn_amount, t.stage, c.at_id,
            extract(epoch from now() - (t.stage_times->>'credited')::timestamptz) secs
     from trades t join customers c on c.id = t.customer_id
     where t.stage = 'paying' and t.stage_times ? 'credited' and not (t.sla_alerted ? 'payout')
       and now() - (t.stage_times->>'credited')::timestamptz > make_interval(secs => $1)`, [s.sla_payout_sec]);
  for (const t of slowPay) {
    await raiseAlert("slow_payout", "critical", `Slow payout ${t.ref}`, `${t.at_id} · ₦${Number(t.ngn_amount).toLocaleString()} paying for ${mins(t.secs)}`, t.ref);
    await q("update trades set sla_alerted = sla_alerted || '{\"payout\":true}' where id = $1", [t.id]);
  }

  // 3. chats waiting on us
  const waiting = await q<any>(
    `select ch.id, c.at_id, extract(epoch from now() - ch.last_customer_at) secs
     from chats ch join customers c on c.id = ch.customer_id
     where ch.status <> 'resolved' and not ch.sla_alerted and ch.last_customer_at is not null
       and (ch.last_admin_at is null or ch.last_admin_at < ch.last_customer_at)
       and now() - ch.last_customer_at > make_interval(secs => $1)`, [s.chat_reply_sec]);
  for (const c of waiting) {
    await raiseAlert("chat_waiting", "warn", "Chat waiting for a reply", `${c.at_id} has waited ${mins(c.secs)}`, `chat:${c.id}`);
    await q("update chats set sla_alerted = true where id = $1", [c.id]);
  }

  // 4. payout float, at most every 6 h
  if (Number(s.float_ngn) < Number(s.float_alert_ngn)) {
    const recent = await one("select 1 from alerts where kind = 'low_float' and created_at > now() - interval '6 hours'");
    if (!recent) await raiseAlert("low_float", "warn", "Low payout float", `Float ₦${Number(s.float_ngn).toLocaleString()} is below ₦${Number(s.float_alert_ngn).toLocaleString()}`);
  }

  // 5. market moved since publish → pause that asset's quotes
  const { version, table } = await currentTable();
  if (version?.market_ref) {
    const m = await getMarket();
    for (const asset of Object.keys(table)) {
      const ref = version.market_ref[asset]?.ngnPerUsd, now = m.data[asset]?.ngnPerUsd;
      if (!ref || !now) continue;
      const moved = Math.abs(now - ref) / ref * 100;
      if (moved > Number(s.market_pause_pct)) {
        const paused = await q("update assets set paused = true, paused_reason = $2 where code = $1 and not paused returning code",
          [asset, `Market moved ${moved.toFixed(2)}% since publish`]);
        if (paused.length) await raiseAlert("market_move", "warn", `${asset} quotes paused`, `Market moved ${moved.toFixed(2)}% since rates were published. Review and republish.`, asset);
      }
    }
  }
}
