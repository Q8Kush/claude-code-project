-- JOCKEY core schema. Money is stored as whole Sudanese pounds (bigint).
create extension if not exists pg_trgm;

create function geo_dist(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision) returns double precision
language sql immutable parallel safe as $$ select 12742000 * asin(sqrt(least(1, sin(radians(lat2-lat1)/2)^2 + cos(radians(lat1))*cos(radians(lat2))*sin(radians(lng2-lng1)/2)^2))) $$;
create function norm_ar(t text) returns text language sql immutable parallel safe as $$ select lower(translate(regexp_replace(coalesce(t,''), '[\u064B-\u0652\u0640''`‘’]', '', 'g'), 'أإآٱىةؤئ', 'اااايهوي')) $$;

-- ───────── cities & zones ─────────
create table cities (
  id serial primary key, slug text not null unique check (slug ~ '^[a-z0-9_-]+$'), name_ar text not null, name_en text not null,
  center_lat double precision not null, center_lng double precision not null, boundary jsonb not null, -- [[lng,lat],...]
  status text not null default 'inactive' check (status in ('active','paused','inactive')), pause_reason text,
  settings jsonb not null default '{}', created_at timestamptz not null default now());
create table operating_zones (
  id serial primary key, city_id int not null references cities, name_ar text not null, name_en text not null default '', polygon jsonb not null,
  status text not null default 'active' check (status in ('active','disabled')), reason text, created_at timestamptz not null default now());
create index on operating_zones(city_id);
create table fare_settings (
  id serial primary key, city_id int not null references cities, booking_fee bigint not null check (booking_fee >= 0), per_km bigint not null check (per_km >= 0), min_fare bigint not null default 0 check (min_fare >= 0),
  round_step int not null default 1 check (round_step > 0), round_mode text not null default 'nearest' check (round_mode in ('nearest','up','down')),
  max_distance_km numeric(6,2), active boolean not null default true, effective_from timestamptz not null default now(), created_by int, note text, created_at timestamptz not null default now());
create index on fare_settings(city_id, effective_from desc);
create table places (id serial primary key, city_id int not null references cities, name_ar text not null default '', name_en text not null default '', kind text not null default 'place', lat double precision not null, lng double precision not null, weight real not null default 1, source text not null default 'osm', search text not null);
create index places_search on places using gin (search gin_trgm_ops);
create index on places(city_id);

-- ───────── people ─────────
create table customers (
  id serial primary key, phone text not null unique, name text not null, photo_id bigint, city_id int references cities, status text not null default 'active' check (status in ('active','suspended','deleted')), status_reason text,
  lang text not null default 'ar', ref_code text not null unique, signup_device text, last_seen_at timestamptz, created_at timestamptz not null default now());
create index on customers(signup_device);
create table drivers (
  id serial primary key, phone text not null unique, name text not null, city_id int references cities, photo_id bigint, national_id text, address text, contact_phone text, birth_date date,
  approval text not null default 'new' check (approval in ('new','under_review','info_required','approved','rejected','suspended')), approval_note text, submitted_at timestamptz, approved_at timestamptz,
  suspended_until timestamptz, availability text not null default 'offline' check (availability in ('offline','available','busy')), go_offline_after boolean not null default false,
  last_lat double precision, last_lng double precision, last_heading real, last_loc_at timestamptz,
  rating_avg numeric(3,2) not null default 0, rating_count int not null default 0, lang text not null default 'ar', ref_code text not null unique, signup_device text, payout_info text, created_at timestamptz not null default now());
create index on drivers(city_id, availability) where approval = 'approved';
create table rickshaws (id serial primary key, driver_id int not null unique references drivers, plate text not null, color text not null default '', vehicle_type text not null default '', updated_at timestamptz not null default now());
create unique index on rickshaws(upper(replace(plate,' ','')));
create table files (id bigserial primary key, owner_type text not null, owner_id int not null, purpose text not null, mime text not null, size int not null, sha256 text not null, path text not null, created_at timestamptz not null default now());
create table driver_documents (id serial primary key, driver_id int not null references drivers, kind text not null, file_id bigint not null references files, status text not null default 'pending' check (status in ('pending','accepted','rejected','replaced')), note text, reviewed_by int, reviewed_at timestamptz, created_at timestamptz not null default now());
create index on driver_documents(driver_id);
create table driver_approval_events (id serial primary key, driver_id int not null references drivers, from_status text, to_status text not null, note text, by_type text not null, by_id int, created_at timestamptz not null default now());
create table driver_sessions (id bigserial primary key, driver_id int not null references drivers, started_at timestamptz not null default now(), ended_at timestamptz, end_reason text);
create unique index one_open_session on driver_sessions(driver_id) where ended_at is null;
create index on driver_sessions(driver_id, started_at);

-- ───────── staff & access ─────────
create table permissions (key text primary key, ar text not null, en text not null, grp text not null, sensitive boolean not null default false);
create table roles (id serial primary key, key text not null unique, name_ar text not null, name_en text not null, system boolean not null default false);
create table role_permissions (role_id int not null references roles on delete cascade, perm text not null references permissions on delete cascade, primary key (role_id, perm));
create table admin_users (id serial primary key, name text not null, email text not null unique, pass_hash text not null, role_id int not null references roles, city_ids int[], status text not null default 'active' check (status in ('active','disabled')), must_change boolean not null default false,
  totp_secret text, totp_on boolean not null default false, totp_last bigint not null default 0, failed int not null default 0, locked_until timestamptz, last_login_at timestamptz, created_at timestamptz not null default now());
create table sessions (id bigserial primary key, token_hash text not null unique, scope text not null check (scope in ('customer','driver','admin')), user_id int not null, device text, ip text, ua text, created_at timestamptz not null default now(), last_used_at timestamptz not null default now(), expires_at timestamptz not null, revoked_at timestamptz);
create index on sessions(scope, user_id) where revoked_at is null;
create table otp_codes (id bigserial primary key, phone text not null, scope text not null, code_hash text not null, attempts int not null default 0, ip text, sent boolean not null default false, used_at timestamptz, expires_at timestamptz not null, created_at timestamptz not null default now());
create index on otp_codes(phone, created_at desc); create index on otp_codes(ip, created_at desc);
create table audit_logs (id bigserial primary key, actor_type text not null, actor_id int, action text not null, entity text, entity_id text, details jsonb, ip text, created_at timestamptz not null default now());
create index on audit_logs(created_at desc); create index on audit_logs(entity, entity_id);
create table settings (key text primary key, value jsonb not null, updated_by int, updated_at timestamptz not null default now());
create table owner_decisions (key text primary key, status text not null default 'pending' check (status in ('pending','approved')), value jsonb not null default '{}', note text, decided_by int references admin_users, decided_at timestamptz);

-- ───────── ledger & wallets ─────────
create table ledger_accounts (code text primary key, name_ar text not null, name_en text not null, type text not null check (type in ('asset','liability','revenue','expense')), sort int not null);
create table wallets (id serial primary key, owner_type text not null check (owner_type in ('customer','driver')), owner_id int not null, balance bigint not null default 0 check (balance >= 0), reserved bigint not null default 0 check (reserved >= 0), created_at timestamptz not null default now(),
  unique (owner_type, owner_id), check (reserved <= balance));
create table wallet_holds (id bigserial primary key, wallet_id int not null references wallets, amount bigint not null check (amount >= 0), reason text not null, ref_type text not null, ref_id bigint not null, status text not null default 'active' check (status in ('active','captured','released')), created_at timestamptz not null default now(), closed_at timestamptz);
create unique index one_active_hold on wallet_holds(wallet_id, reason, ref_type, ref_id) where status = 'active';
create table ledger_journals (id bigserial primary key, type text not null, ref_type text, ref_id bigint, idem_key text not null unique, city_id int references cities, memo text, by_type text not null default 'system', by_id int, created_at timestamptz not null default now());
create index on ledger_journals(created_at); create index on ledger_journals(ref_type, ref_id);
create table ledger_entries (id bigserial primary key, journal_id bigint not null references ledger_journals, account text not null references ledger_accounts, wallet_id int references wallets, debit bigint not null default 0 check (debit >= 0), credit bigint not null default 0 check (credit >= 0), memo text, check ((debit = 0) <> (credit = 0)), check ((account in ('CUSTOMER_WALLETS','DRIVER_WALLETS')) = (wallet_id is not null)));
create index on ledger_entries(journal_id); create index on ledger_entries(wallet_id) where wallet_id is not null; create index on ledger_entries(account);
create table wallet_transactions (id bigserial primary key, wallet_id int not null references wallets, journal_id bigint not null references ledger_journals, type text not null, amount bigint not null, balance_after bigint not null, memo text, ref_type text, ref_id bigint, created_at timestamptz not null default now(), unique (wallet_id, journal_id));
create index on wallet_transactions(wallet_id, id desc);
create function ledger_balanced() returns trigger language plpgsql as $$ declare d bigint; begin
  select coalesce(sum(debit),0)-coalesce(sum(credit),0) into d from ledger_entries where journal_id = new.journal_id;
  if d <> 0 then raise exception 'LEDGER_UNBALANCED journal % diff %', new.journal_id, d; end if; return null; end $$;
create constraint trigger ledger_balanced after insert on ledger_entries deferrable initially deferred for each row execute function ledger_balanced();
create function no_change() returns trigger language plpgsql as $$ begin raise exception '% is append-only', tg_table_name; end $$;
create trigger ro before update or delete on ledger_entries for each row execute function no_change();
create trigger ro before update or delete on ledger_journals for each row execute function no_change();
create trigger ro before update or delete on wallet_transactions for each row execute function no_change();
create trigger ro before update or delete on audit_logs for each row execute function no_change();

create table payment_methods (key text primary key, name_ar text not null, name_en text not null, kind text not null check (kind in ('trip','transfer')), enabled boolean not null default false, details text not null default '', sort int not null default 0);
create table topups (id bigserial primary key, wallet_id int not null references wallets, amount bigint not null check (amount > 0), method text not null references payment_methods, reference text not null, evidence_file_id bigint references files, status text not null default 'pending' check (status in ('pending','approved','rejected')), idem_key text not null, note text, reviewed_by int, reviewed_at timestamptz, created_at timestamptz not null default now(), unique (wallet_id, idem_key));
create unique index topup_ref on topups(method, lower(reference)) where status <> 'rejected';
create table settlements (id serial primary key, city_id int references cities, min_amount bigint not null default 0, status text not null default 'open' check (status in ('open','closed')), created_by int, created_at timestamptz not null default now(), closed_at timestamptz);
create table withdrawals (id bigserial primary key, wallet_id int not null references wallets, settlement_id int references settlements, amount bigint not null check (amount > 0), method text not null references payment_methods, destination text not null, status text not null default 'pending' check (status in ('pending','approved','paid','rejected')), idem_key text not null, reference text, note text, approved_by int, approved_at timestamptz, paid_by int, paid_at timestamptz, created_at timestamptz not null default now(), unique (wallet_id, idem_key));
create table adjustments (id serial primary key, wallet_id int not null references wallets, amount bigint not null check (amount <> 0), kind text not null check (kind in ('refund','correction')), trip_id int, reason text not null, status text not null default 'pending' check (status in ('pending','approved','rejected')), created_by int not null, reviewed_by int, reviewed_at timestamptz, created_at timestamptz not null default now());

-- ───────── promotions ─────────
create table coupons (id serial primary key, code text not null unique, title_ar text not null default '', title_en text not null default '', kind text not null check (kind in ('percent','fixed')), value bigint not null check (value > 0), max_discount bigint, funded_by text not null check (funded_by in ('jockey','driver')), starts_at timestamptz not null default now(), ends_at timestamptz, total_limit int, per_customer int not null default 1, min_trip bigint not null default 0, city_ids int[], first_trip_only boolean not null default false, active boolean not null default true, created_by int, created_at timestamptz not null default now(), check (kind <> 'percent' or value <= 100));
create table referral_campaigns (id serial primary key, name text not null, status text not null default 'paused' check (status in ('active','paused','ended')), min_trips int not null default 1 check (min_trips >= 0), min_trip_total bigint not null default 0, reward_type text not null default 'wallet' check (reward_type in ('wallet','coupon')), referrer_reward bigint not null default 0, invitee_reward bigint not null default 0, max_per_referrer int, max_rewards int, starts_at timestamptz not null default now(), ends_at timestamptz, created_by int, created_at timestamptz not null default now());
create table referrals (id serial primary key, campaign_id int references referral_campaigns, referrer_type text not null check (referrer_type in ('customer','driver')), referrer_id int not null, invitee_id int not null unique references customers, status text not null default 'pending' check (status in ('pending','rewarded','flagged','rejected','expired')), flag_reason text, trips int not null default 0, rewarded_at timestamptz, created_at timestamptz not null default now());
create index on referrals(referrer_type, referrer_id);

-- ───────── trips ─────────
create table trips (
  id serial primary key, code text not null unique, city_id int not null references cities, customer_id int not null references customers, driver_id int references drivers, idem_key text not null,
  status text not null default 'searching' check (status in ('searching','offered','assigned','driver_arriving','driver_arrived','in_progress','completed','cancelled','expired')),
  pickup_lat double precision not null, pickup_lng double precision not null, pickup_name text not null, dest_lat double precision not null, dest_lng double precision not null, dest_name text not null, note text,
  distance_m int not null check (distance_m > 0), duration_s int not null, route jsonb not null,
  fare_snapshot jsonb not null, booking_fee bigint not null, per_km bigint not null, base_fare bigint not null check (base_fare >= 0), customer_pct numeric(5,2) not null, driver_pct numeric(5,2) not null, customer_commission bigint not null, driver_commission bigint not null,
  coupon_id int references coupons, coupon_snapshot jsonb, discount bigint not null default 0 check (discount >= 0), discount_by text, total bigint not null check (total >= 0), payment_method text not null references payment_methods,
  cancel_fee_quote bigint not null default 0, round int not null default 0, search_started_at timestamptz not null default now(), no_driver_since timestamptz, next_dispatch_at timestamptz default now(),
  eta_s int, assigned_at timestamptz, arrived_at timestamptz, started_at timestamptz, completed_at timestamptz, cancelled_at timestamptz, cancelled_by text, cancel_reason text, cancel_fee bigint not null default 0, created_at timestamptz not null default now(),
  unique (customer_id, idem_key), check (total = base_fare + customer_commission - discount));
create unique index one_active_trip_customer on trips(customer_id) where status in ('searching','offered','assigned','driver_arriving','driver_arrived','in_progress');
create unique index one_active_trip_driver on trips(driver_id) where status in ('assigned','driver_arriving','driver_arrived','in_progress');
create index on trips(status) where status in ('searching','offered'); create index on trips(city_id, created_at desc); create index on trips(driver_id, created_at desc); create index on trips(customer_id, created_at desc); create index on trips(completed_at) where status = 'completed';
create sequence trip_code_seq start 1001;
-- the database itself refuses an illegal state change
create function trip_state_guard() returns trigger language plpgsql as $$ begin
  if new.status = old.status then return new; end if;
  if not (case old.status
    when 'searching' then new.status in ('offered','cancelled','expired')
    when 'offered' then new.status in ('assigned','searching','cancelled','expired')
    when 'assigned' then new.status in ('driver_arriving','driver_arrived','searching','cancelled')
    when 'driver_arriving' then new.status in ('driver_arrived','searching','cancelled')
    when 'driver_arrived' then new.status in ('in_progress','searching','cancelled')
    when 'in_progress' then new.status in ('completed','cancelled')
    else false end) then raise exception 'BAD_TRANSITION % -> %', old.status, new.status; end if; return new; end $$;
create trigger trip_state_guard before update of status on trips for each row execute function trip_state_guard();
create table trip_events (id bigserial primary key, trip_id int not null references trips, from_status text, to_status text, event text not null, by_type text not null, by_id int, lat double precision, lng double precision, details jsonb, created_at timestamptz not null default now());
create index on trip_events(trip_id, id);
create table trip_assignments (id bigserial primary key, trip_id int not null references trips, driver_id int not null references drivers, round int not null, distance_m int, eta_s int, status text not null default 'pending' check (status in ('pending','accepted','rejected','expired','cancelled','released')), offered_at timestamptz not null default now(), expires_at timestamptz not null, responded_at timestamptz, unique (trip_id, driver_id));
create unique index one_acceptance on trip_assignments(trip_id) where status = 'accepted';
create index on trip_assignments(driver_id, status); create index on trip_assignments(driver_id, offered_at desc);
create table trip_locations (id bigserial primary key, trip_id int not null references trips, driver_id int not null, lat double precision not null, lng double precision not null, at timestamptz not null default now());
create index on trip_locations(trip_id, at); create index on trip_locations(at);
create table trip_destination_changes (id serial primary key, trip_id int not null references trips, old_lat double precision not null, old_lng double precision not null, old_name text not null, new_lat double precision not null, new_lng double precision not null, new_name text not null, old_total bigint not null, new_total bigint not null, quote jsonb not null, status text not null default 'pending' check (status in ('pending','approved','rejected','expired')), requested_at timestamptz not null default now(), customer_approved_at timestamptz not null default now(), driver_responded_at timestamptz, expires_at timestamptz not null);
create unique index one_pending_change on trip_destination_changes(trip_id) where status = 'pending';
create table trip_messages (id bigserial primary key, trip_id int not null references trips, by_type text not null, body text not null check (length(body) <= 500), created_at timestamptz not null default now());
create index on trip_messages(trip_id, id);
create table ratings (id serial primary key, trip_id int not null unique references trips, driver_id int not null references drivers, customer_id int not null references customers, stars int not null check (stars between 1 and 5), comment text, created_at timestamptz not null default now());
create index on ratings(driver_id);
create table cancellations (id serial primary key, trip_id int not null references trips, by_type text not null, by_id int, stage text not null, reason text not null, fee bigint not null default 0, fee_status text not null default 'none' check (fee_status in ('none','paid','unpaid','waived')), waived_by int, waive_reason text, created_at timestamptz not null default now());
create index on cancellations(trip_id);
create table driver_violations (id serial primary key, driver_id int not null references drivers, trip_id int references trips, kind text not null, points int not null, note text, status text not null default 'active' check (status in ('active','removed')), removed_by int, remove_reason text, created_at timestamptz not null default now());
create index on driver_violations(driver_id, created_at);
create table coupon_redemptions (id serial primary key, coupon_id int not null references coupons, customer_id int not null references customers, trip_id int not null unique references trips, amount bigint not null, status text not null default 'reserved' check (status in ('reserved','used','released')), created_at timestamptz not null default now());
create index on coupon_redemptions(coupon_id, customer_id);

-- ───────── support, notifications ─────────
create table support_tickets (id serial primary key, by_type text not null check (by_type in ('customer','driver')), by_id int not null, trip_id int references trips, city_id int references cities, category text not null, subject text not null, status text not null default 'open' check (status in ('open','in_progress','waiting','resolved','closed')), priority text not null default 'normal' check (priority in ('low','normal','high')), assigned_to int references admin_users, resolved_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table ticket_messages (id bigserial primary key, ticket_id int not null references support_tickets, by_type text not null, by_id int, body text not null, file_id bigint references files, internal boolean not null default false, created_at timestamptz not null default now());
create table complaints (id serial primary key, ticket_id int not null unique references support_tickets, trip_id int not null references trips, against_type text not null, against_id int not null, status text not null default 'open' check (status in ('open','upheld','dismissed')), decision_note text, decided_by int, decided_at timestamptz, created_at timestamptz not null default now());
create table notifications (id bigserial primary key, to_type text not null, to_id int not null, kind text not null, title_ar text not null, title_en text not null, body_ar text not null default '', body_en text not null default '', data jsonb not null default '{}', read_at timestamptz, push_status text not null default 'pending' check (push_status in ('pending','sent','none','failed')), attempts int not null default 0, next_try_at timestamptz not null default now(), created_at timestamptz not null default now());
create index on notifications(to_type, to_id, id desc); create index on notifications(next_try_at) where push_status = 'pending';
create table push_subscriptions (id serial primary key, scope text not null, user_id int not null, endpoint text not null unique, keys jsonb not null, created_at timestamptz not null default now());
create table driver_daily_summaries (driver_id int not null references drivers, day date not null, first_online timestamptz, last_online timestamptz, online_s int not null default 0, trip_s int not null default 0, wait_s int not null default 0, completed int not null default 0, cancelled int not null default 0, meters bigint not null default 0, revenue bigint not null default 0, commission bigint not null default 0, net bigint not null default 0, updated_at timestamptz not null default now(), primary key (driver_id, day));
create table error_events (id bigserial primary key, source text not null, message text not null, stack text, context jsonb, created_at timestamptz not null default now());

-- ───────── AI office ─────────
create table ai_employees (key text primary key, name_ar text not null, name_en text not null, role_ar text not null, role_en text not null, duties jsonb not null, tools text[] not null, color text not null, enabled boolean not null default true, sort int not null);
create table ai_tasks (id serial primary key, employee text not null references ai_employees, parent_id int references ai_tasks, title text not null, instruction text not null default '', kind text not null, params jsonb not null default '{}', status text not null default 'queued' check (status in ('queued','running','done','failed','blocked')), result text, data jsonb, source text not null default 'owner', created_by int, reviewed_by text, review_note text, created_at timestamptz not null default now(), started_at timestamptz, finished_at timestamptz);
create index on ai_tasks(status); create index on ai_tasks(employee, id desc);
create table ai_messages (id bigserial primary key, from_key text not null, to_key text not null, task_id int references ai_tasks, body text not null, admin_id int, created_at timestamptz not null default now());
create index on ai_messages(id desc);
create table ai_reports (id serial primary key, employee text not null references ai_employees, task_id int references ai_tasks, title text not null, body text not null, data jsonb, created_at timestamptz not null default now());
create table ai_approvals (id serial primary key, employee text not null references ai_employees, task_id int references ai_tasks, action text not null, params jsonb not null, title text not null, reason text not null, required_perm text not null, status text not null default 'pending' check (status in ('pending','approved','rejected','failed','undone')), decided_by int, decided_at timestamptz, result jsonb, created_at timestamptz not null default now());
create table ai_activity (id bigserial primary key, employee text not null, task_id int, tool text not null, params jsonb, ok boolean not null, summary text, created_at timestamptz not null default now());
create table ai_alerts (id serial primary key, kind text not null, dedupe text not null unique, severity text not null, city_id int, title text not null, body text not null, status text not null default 'open' check (status in ('open','closed')), created_at timestamptz not null default now());

insert into ledger_accounts values
 ('BANK','البنك (بنكك والتحويلات)','Bank (Bankak & transfers)','asset',1),
 ('DRIVER_CASH','نقد حصّله السائقون','Cash collected by drivers','asset',2),
 ('CUSTOMER_WALLETS','محافظ العملاء','Customer wallets','liability',3),
 ('DRIVER_WALLETS','محافظ السائقين','Driver wallets','liability',4),
 ('REV_CUSTOMER_COMMISSION','عمولة العملاء','Customer commission','revenue',5),
 ('REV_DRIVER_COMMISSION','عمولة السائقين','Driver commission','revenue',6),
 ('REV_CANCEL_FEES','رسوم الإلغاء','Cancellation fees','revenue',7),
 ('EXP_DISCOUNTS','خصومات على حساب جوكي','Discounts funded by Jockey','expense',8),
 ('EXP_REFERRALS','مكافآت الدعوات','Referral rewards','expense',9),
 ('EXP_REFUNDS','استردادات للعملاء','Refunds','expense',10),
 ('CORRECTIONS','تصحيحات محاسبية','Accounting corrections','expense',11);
insert into payment_methods values
 ('cash','كاش للسائق','Cash to driver','trip',false,'',1),('wallet','محفظة جوكي','Jockey wallet','trip',true,'',2),
 ('bankak','بنكك','Bankak','transfer',false,'',3),('bank_transfer','تحويل بنكي','Bank transfer','transfer',false,'',4),('other_transfer','تحويل آخر','Other local transfer','transfer',false,'',5);
