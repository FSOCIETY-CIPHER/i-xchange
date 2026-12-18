import { randomUUID } from "node:crypto";
import { Q, q, HttpError } from "./db.js";

/* Double-entry ledger. Every posting is a set of lines whose amounts sum to
   zero, written inside the caller's transaction. Balances are never stored;
   they are the sum of lines. Amounts are integer kobo. */
export type Line = { account: string; kobo: bigint | number };

export const userAcct = (customerId: string) => `user:${customerId}:ngn`;
export const toKobo = (ngn: number) => BigInt(Math.round(ngn * 100));

export async function post(qq: Q, lines: Line[], memo: string, refType: string, refId: string) {
  const sum = lines.reduce((s, l) => s + BigInt(l.kobo), 0n);
  if (sum !== 0n) throw new HttpError(500, "ledger_unbalanced", `Posting does not balance (${sum})`);
  const txn = randomUUID();
  for (const l of lines)
    await qq("insert into ledger_entries(txn_id, account, amount_kobo, memo, ref_type, ref_id) values ($1,$2,$3,$4,$5,$6)",
      [txn, l.account, BigInt(l.kobo).toString(), memo, refType, refId]);
  return txn;
}

export async function balanceKobo(account: string, qq: Q = q) {
  const r = await qq<{ b: string }>("select coalesce(sum(amount_kobo), 0)::text b from ledger_entries where account = $1", [account]);
  return BigInt(r[0].b);
}

/** Global invariant: every transaction sums to zero. Returns offending txn ids. */
export async function checkInvariant() {
  return q<{ txn_id: string }>("select txn_id from ledger_entries group by txn_id having sum(amount_kobo) <> 0 limit 20");
}
