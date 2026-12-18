import { q, one } from "./db.js";

/* Alerts are always stored; Telegram delivery is best-effort and recorded.
   Messages carry only @ID / refs, never personal data. */
export type Severity = "info" | "warn" | "critical";
const ICON: Record<Severity, string> = { info: "🟢", warn: "🟠", critical: "🔴" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function telegramConfigured() {
  return !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

async function tgCall(method: string, payload: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || `telegram ${res.status}`);
  return j.result;
}

export async function raiseAlert(kind: string, severity: Severity, title: string, body: string, entityRef?: string) {
  const row = await one<{ id: number }>(
    "insert into alerts(kind, severity, title, body, entity_ref) values ($1,$2,$3,$4,$5) returning id",
    [kind, severity, title, body, entityRef || null]);
  const id = row!.id;
  if (!telegramConfigured()) {
    await q("update alerts set telegram_error = 'not configured' where id = $1", [id]);
    return id;
  }
  try {
    const base = process.env.PUBLIC_BASE_URL || "";
    await tgCall("sendMessage", {
      chat_id: process.env.TELEGRAM_CHAT_ID,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text: `${ICON[severity]} <b>${esc(title)}</b>\n${esc(body)}${base ? `\n<a href="${base}/admin#/alerts">Open in admin</a>` : ""}`,
      reply_markup: { inline_keyboard: [[{ text: "✅ Acknowledge", callback_data: `ack:${id}` }]] },
    });
    await q("update alerts set telegram_sent = true, telegram_error = null where id = $1", [id]);
  } catch (e: any) {
    await q("update alerts set telegram_error = $2 where id = $1", [id, String(e?.message || e).slice(0, 200)]);
  }
  return id;
}

/** Telegram → us: the Acknowledge button. Verified by the secret-token header. */
export async function handleTelegramUpdate(update: any) {
  const cb = update?.callback_query;
  if (!cb?.data?.startsWith("ack:")) return;
  const alertId = Number(cb.data.slice(4));
  const admin = await one<{ id: string; name: string }>("select id, name from admins where telegram_user_id = $1 and not disabled", [cb.from?.id]);
  let text = "Not linked to an admin account. Ask a super admin to add your Telegram ID.";
  if (admin) {
    await q("update alerts set acked_by = $1, acked_via = 'telegram', acked_at = now() where id = $2 and acked_at is null", [admin.id, alertId]);
    text = `Acknowledged by ${admin.name}`;
  }
  await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text }).catch(() => {});
}
