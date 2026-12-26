// Double-entry ledger. This file is the ONLY place that changes a wallet balance.
import { conflict } from './errors.js';
const ACC = { customer: 'CUSTOMER_WALLETS', driver: 'DRIVER_WALLETS' };
export async function wallet(c, type, id, lock = false) {
  await c.run('insert into wallets(owner_type,owner_id) values ($1,$2) on conflict do nothing', [type, id]);
  return c.one(`select * from wallets where owner_type=$1 and owner_id=$2${lock ? ' for update' : ''}`, [type, id]);
}
/**
 * Post one balanced journal. lines: [{ account | wallet, dr | cr, memo }]. idem makes a repeat a no-op (returns null).
 * Must run inside a transaction. The database re-checks the balance at commit and refuses negative wallets.
 */
export async function post(c, { type, idem, refType = null, refId = null, cityId = null, memo = null, by = {}, lines, at = null }) {
  const L = lines.filter((l) => (l.dr || 0) !== 0 || (l.cr || 0) !== 0);
  for (const l of L) if (![l.dr || 0, l.cr || 0].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error('ledger: invalid amount');
  const diff = L.reduce((a, l) => a + (l.dr || 0) - (l.cr || 0), 0); if (diff !== 0) throw new Error(`ledger: unbalanced ${type} (${diff})`);
  if (!L.length) return null;
  const j = await c.one('insert into ledger_journals(type,ref_type,ref_id,idem_key,city_id,memo,by_type,by_id,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9,now())) on conflict (idem_key) do nothing returning id', [type, refType, refId, idem, cityId, memo, by.type || 'system', by.id || null, at]);
  if (!j) return null;
  const nets = new Map();
  for (const l of L) {
    await c.run('insert into ledger_entries(journal_id,account,wallet_id,debit,credit,memo) values ($1,$2,$3,$4,$5,$6)', [j.id, l.wallet ? ACC[l.wallet.owner_type] : l.account, l.wallet?.id || null, l.dr || 0, l.cr || 0, l.memo || null]);
    if (l.wallet) nets.set(l.wallet.id, (nets.get(l.wallet.id) || 0) + (l.cr || 0) - (l.dr || 0));
  }
  for (const id of [...nets.keys()].sort((a, b) => a - b)) {
    const n = nets.get(id); const w = await c.one('update wallets set balance = balance + $2 where id=$1 and balance + $2 >= reserved returning balance', [id, n]);
    if (!w) throw conflict('INSUFFICIENT_FUNDS', 'الرصيد المتاح في المحفظة ما كافي', 'Insufficient available wallet balance');
    await c.run('insert into wallet_transactions(wallet_id,journal_id,type,amount,balance_after,memo,ref_type,ref_id,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9,now()))', [id, j.id, type, n, w.balance, memo, refType, refId, at]);
  }
  return j.id;
}
/** Reserve money for a later capture. Reserved money cannot be spent or withdrawn. */
export async function hold(c, w, amount, reason, refType, refId) {
  if (!amount) return null;
  const r = await c.one('update wallets set reserved = reserved + $2 where id=$1 and balance - reserved >= $2 returning id', [w.id, amount]);
  if (!r) throw conflict('INSUFFICIENT_FUNDS', 'الرصيد المتاح في المحفظة ما كافي', 'Insufficient available wallet balance');
  return c.one('insert into wallet_holds(wallet_id,amount,reason,ref_type,ref_id) values ($1,$2,$3,$4,$5) returning *', [w.id, amount, reason, refType, refId]);
}
/** Close active holds for a reference (before posting the real entry, or when it is cancelled). */
export async function closeHolds(c, refType, refId, status, reason = null) {
  const hs = await c.q("update wallet_holds set status=$3, closed_at=now() where ref_type=$1 and ref_id=$2 and status='active' and ($4::text is null or reason=$4) returning wallet_id, amount", [refType, refId, status, reason]);
  for (const h of hs) await c.run('update wallets set reserved = reserved - $2 where id=$1', [h.wallet_id, h.amount]); return hs;
}
/** Independent re-computation of the books. Every check should return zero rows. */
export const CHECKS = [
  ['balanced', 'كل قيد متوازن (مدين = دائن)', 'Every journal balances', 'select journal_id id, sum(debit)-sum(credit) diff from ledger_entries group by 1 having sum(debit)<>sum(credit)'],
  ['wallets', 'رصيد كل محفظة = مجموع قيودها', 'Wallet balance equals its entries', "select w.id, w.balance, coalesce(sum(e.credit-e.debit),0) ledger from wallets w left join ledger_entries e on e.wallet_id=w.id group by w.id having w.balance<>coalesce(sum(e.credit-e.debit),0)"],
  ['statement', 'كشف كل محفظة = رصيدها', 'Wallet statement equals its balance', 'select w.id, w.balance, coalesce(sum(t.amount),0) statement from wallets w left join wallet_transactions t on t.wallet_id=w.id group by w.id having w.balance<>coalesce(sum(t.amount),0)'],
  ['reserved', 'المحجوز = الحجوزات النشطة', 'Reserved equals active holds', "select w.id, w.reserved, coalesce(sum(h.amount),0) holds from wallets w left join wallet_holds h on h.wallet_id=w.id and h.status='active' group by w.id having w.reserved<>coalesce(sum(h.amount),0)"],
  ['trips', 'كل مشوار مكتمل له قيد واحد بنفس المبالغ', 'Every completed trip has one matching journal', "select t.id, t.code, t.customer_commission+t.driver_commission expected, coalesce(sum(e.credit-e.debit) filter (where e.account in ('REV_CUSTOMER_COMMISSION','REV_DRIVER_COMMISSION')),0) posted from trips t left join ledger_journals j on j.ref_type='trip' and j.ref_id=t.id and j.type='trip' left join ledger_entries e on e.journal_id=j.id where t.status='completed' group by t.id having t.customer_commission+t.driver_commission<>coalesce(sum(e.credit-e.debit) filter (where e.account in ('REV_CUSTOMER_COMMISSION','REV_DRIVER_COMMISSION')),0) or (count(distinct j.id)<>1 and t.base_fare>0)"],
  ['topups', 'كل إيداع معتمد له قيد بنفس المبلغ', 'Every approved deposit is posted', "select t.id, t.amount, coalesce(sum(e.debit),0) posted from topups t left join ledger_journals j on j.ref_type='topup' and j.ref_id=t.id left join ledger_entries e on e.journal_id=j.id and e.account='BANK' where t.status='approved' group by t.id having t.amount<>coalesce(sum(e.debit),0)"],
  ['withdrawals', 'كل سحب مدفوع له قيد بنفس المبلغ', 'Every paid withdrawal is posted', "select t.id, t.amount, coalesce(sum(e.credit),0) posted from withdrawals t left join ledger_journals j on j.ref_type='withdrawal' and j.ref_id=t.id left join ledger_entries e on e.journal_id=j.id and e.account='BANK' where t.status='paid' group by t.id having t.amount<>coalesce(sum(e.credit),0)"],
  ['driver_cash', 'النقد عند السائقين تمت تسويته في نفس القيد', 'Cash held by drivers nets to zero', "select account, sum(debit-credit) diff from ledger_entries where account='DRIVER_CASH' group by 1 having sum(debit-credit)<>0"],
  ['stale_holds', 'ما في حجز معلّق لمشوار منتهي', 'No hold left on a finished trip', "select h.id, h.ref_id trip, h.amount from wallet_holds h join trips t on h.ref_type='trip' and t.id=h.ref_id where h.status='active' and t.status in ('completed','cancelled','expired')"],
];
export async function integrity(c) { const out = []; for (const [key, ar, en, sql] of CHECKS) { const rows = await c.q(sql + ' limit 50'); out.push({ key, ar, en, ok: !rows.length, rows }); } return out; }
