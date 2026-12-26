import { one } from './db.js'; import { wallet, post } from './ledger.js'; import { notify } from './notify.js';
export const activeCampaign = (c = { one }) => c.one("select * from referral_campaigns where status='active' and starts_at<=now() and (ends_at is null or ends_at>now()) order by id desc limit 1");
/** Link a new customer to whoever invited them. Same device or same phone as the inviter is flagged for human review, never paid automatically. */
export async function registerReferral(c, invitee, code) {
  if (!code) return; let type = 'customer', r = await c.one('select id, phone, signup_device from customers where ref_code=upper($1)', [code]); if (!r) { type = 'driver'; r = await c.one('select id, phone, signup_device from drivers where ref_code=upper($1)', [code]); } if (!r || (type === 'customer' && r.id === invitee.id)) return;
  let flag = null; if (r.phone === invitee.phone) flag = 'same_phone'; else if (invitee.signup_device && (r.signup_device === invitee.signup_device || (await c.one('select 1 from customers where signup_device=$1 and id<>$2 limit 1', [invitee.signup_device, invitee.id])))) flag = 'same_device';
  const camp = await activeCampaign(c); await c.run('insert into referrals(campaign_id,referrer_type,referrer_id,invitee_id,status,flag_reason) values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [camp?.id || null, type, r.id, invitee.id, flag ? 'flagged' : 'pending', flag]);
}
export async function onTripCompleted(c, t) {
  const r = await c.one("select * from referrals where invitee_id=$1 and status='pending' for update", [t.customer_id]); if (!r) return; const camp = r.campaign_id && (await c.one('select * from referral_campaigns where id=$1 for update', [r.campaign_id])); if (!camp) return;
  if (camp.status !== 'active' || (camp.ends_at && camp.ends_at < new Date())) { if (camp.status === 'ended' || camp.ends_at < new Date()) await c.run("update referrals set status='expired' where id=$1", [r.id]); return; } if (r.referrer_type === 'driver' && r.referrer_id === t.driver_id && camp.min_trips < 2) { await c.run("update referrals set status='flagged', flag_reason='self_trip' where id=$1", [r.id]); return; }
  const n = (await c.one("select count(*) n from trips where customer_id=$1 and status='completed' and base_fare>=$2", [t.customer_id, camp.min_trip_total])).n; await c.run('update referrals set trips=$2 where id=$1', [r.id, n]); if (n >= camp.min_trips) await rewardReferral(c, r, camp);
}
export async function rewardReferral(c, r, camp, by) {
  const u = await c.one("select count(*) n, count(*) filter (where referrer_type=$2 and referrer_id=$3) mine from referrals where campaign_id=$1 and status='rewarded'", [camp.id, r.referrer_type, r.referrer_id]); if ((camp.max_rewards && u.n >= camp.max_rewards) || (camp.max_per_referrer && u.mine >= camp.max_per_referrer)) { await c.run("update referrals set status='expired', flag_reason='limit' where id=$1", [r.id]); return false; }
  const give = async (type, id, amount, key) => {
    if (!amount) return;
    if (camp.reward_type === 'wallet' || type === 'driver') await post(c, { type: 'referral', idem: `referral:${r.id}:${key}`, refType: 'referral', refId: r.id, memo: 'مكافأة دعوة', by, lines: [{ account: 'EXP_REFERRALS', dr: amount }, { wallet: await wallet(c, type, id, true), cr: amount }] });
    else await c.run("insert into coupons(code,title_ar,title_en,kind,value,funded_by,total_limit,per_customer,ends_at) values ($1,'مكافأة دعوة','Referral reward','fixed',$2,'jockey',1,1,now()+interval '60 days') on conflict do nothing", [`REF${r.id}${key[0].toUpperCase()}`, amount]);
    const cp = camp.reward_type === 'coupon' && type === 'customer' ? `REF${r.id}${key[0].toUpperCase()}` : null; await notify(c, type, id, 'referral', ['وصلتك مكافأة دعوة 🎁', 'Referral reward 🎁'], cp ? [`كوبون خصم ${amount} ج.س: ${cp}`, `Coupon worth ${amount} SDG: ${cp}`] : [`${amount} ج.س اتضافت لمحفظتك`, `${amount} SDG was added to your wallet`]);
  };
  await give(r.referrer_type, r.referrer_id, camp.referrer_reward, 'referrer'); await give('customer', r.invitee_id, camp.invitee_reward, 'invitee'); await c.run("update referrals set status='rewarded', rewarded_at=now() where id=$1", [r.id]); return true;
}
