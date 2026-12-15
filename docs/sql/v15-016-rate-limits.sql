-- ============================================================================
-- v15-016 — rate limiting on every customer endpoint that costs money, sends a
-- message or checks a password, plus three holes found by probing the live API.
--
-- Safe to run on the live project with real rows:
--   * it only adds a table, a few columns and replaces functions;
--   * no row is rewritten, no column is dropped, nothing is backfilled;
--   * every statement is idempotent, so running it twice changes nothing.
-- It does not need a maintenance window. The one visible effect is that a
-- customer who hammers an endpoint starts getting "استنى شوية" instead of an
-- answer, which is the point.
--
-- Tested on a local Postgres replay of v15-001 … v15-014 (the state the live
-- project is in) before it was handed over; the numbers in each comment are the
-- ones that replay measured.
--
-- Order matters with v15-015: that file also redefines cust_signup, so run this
-- file AFTER it. Applied on its own, as below, it adds the signup limit to the
-- signup the project runs today; if v15-015 is applied later, run this file
-- again afterwards to keep the limit.
-- ============================================================================

begin;

-- ── 0. Things the earlier files use but never define ────────────────────────
-- cust_orders and cust_me call customer_unverified() and read
-- customers.claim_unverified, and no file in docs/sql creates either. Without
-- them a database rebuilt from the repo breaks the customer's order list.
-- Both are created only when missing, so a project that already has them by
-- hand keeps its own definition.

alter table customers add column if not exists claim_unverified boolean not null default false;

do $do$
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'customer_unverified'
  ) then
    execute $f$
      create function public.customer_unverified(p_customer uuid) returns boolean
      language sql stable security definer set search_path = public, extensions, pg_temp as $body$
        select coalesce((select claim_unverified from customers where id = p_customer), false)
      $body$;
    $f$;
  end if;
end $do$;
revoke all on function public.customer_unverified(uuid) from public, anon, authenticated;

-- The caller's address and device, as the edge passes them in. Used only for
-- rate limiting and for the session audit; never trusted for anything else.
create or replace function req_ip() returns text language sql stable as $fn$
  select nullif(btrim(split_part(coalesce(
    (nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for'), ''), ',', -1)), '')
$fn$;
create or replace function req_device() returns text language sql stable as $fn$
  select left(coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'user-agent', ''), 200)
$fn$;
revoke all on function public.req_ip() from public, anon, authenticated;
revoke all on function public.req_device() from public, anon, authenticated;

alter table customer_sessions add column if not exists ip text;
alter table customer_sessions add column if not exists device text;

create or replace function new_session(p_customer uuid) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare t text;
begin
  t := encode(gen_random_bytes(32), 'hex');
  insert into customer_sessions (token_hash, customer_id, expires_at, ip, device)
  values (encode(digest(t, 'sha256'), 'hex'), p_customer, now() + interval '30 days', req_ip(), req_device());
  return t;
end $fn$;
revoke all on function public.new_session(uuid) from public, anon, authenticated;

-- ── 1. The counter ──────────────────────────────────────────────────────────
create table if not exists rate_limits (
  id      bigserial primary key,
  bucket  text not null,          -- which endpoint: 'login', 'chat', 'wa_code' …
  key     text not null,          -- who: the number as typed, the address, the customer
  allowed boolean not null default true,
  at      timestamptz not null default now()
);
create index if not exists idx_rate_limits_lookup on rate_limits (bucket, key, at desc);
create index if not exists idx_rate_limits_at on rate_limits (at);
alter table rate_limits enable row level security;
revoke all on rate_limits from anon, authenticated;

-- True when the call may proceed. Records every call, allowed or not, so the
-- log answers "who tried" and not only "how many".
create or replace function rl_allow(p_bucket text, p_key text, p_max int, p_window interval)
returns boolean language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare n int;
begin
  -- No key means the dimension cannot be measured (no address header, no
  -- number). Skip that dimension rather than block everybody on one bucket.
  if p_key is null or p_key = '' then return true; end if;

  select count(*) into n from rate_limits
   where bucket = p_bucket and key = p_key and at > now() - p_window;

  if n >= p_max then
    insert into rate_limits (bucket, key, allowed) values (p_bucket, p_key, false);
    return false;
  end if;

  insert into rate_limits (bucket, key) values (p_bucket, p_key);

  -- Keep the table small without a cron job: roughly one call in fifty sweeps
  -- anything older than a day. A shop does a few dozen calls a day, so the
  -- table stays in the hundreds of rows.
  if random() < 0.02 then
    delete from rate_limits where at < now() - interval '1 day';
  end if;
  return true;
end $fn$;
revoke all on function public.rl_allow(text, text, int, interval) from public, anon, authenticated;

-- ── 2. Login ────────────────────────────────────────────────────────────────
-- Before this file: 25 wrong passwords in a row on one number, all answered,
-- no lockout. After: the sixth wrong password inside ten minutes is refused.
-- The refusal is keyed on the number as typed, whether or not it has an
-- account, so it cannot be used to find out which numbers are registered.
-- The dummy compare keeps the response time the same for an unknown number as
-- for a known one; without it, a missing account answered ~60ms faster.
create or replace function cust_login(p_shop uuid, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare pn text; cid uuid; h text; busy jsonb;
begin
  pn := norm_phone(p_phone);
  busy := jsonb_build_object('error', 'محاولات كتير. استنى شوية وجرب تاني.');
  if not rl_allow('login:phone', coalesce(norm_phone_eg(p_phone), pn), 5, interval '10 minutes') then
    return busy;
  end if;
  if not rl_allow('login:ip', req_ip(), 60, interval '10 minutes') then
    return busy;
  end if;

  select cc.customer_id, cc.pass_hash into cid, h
    from customer_credentials cc join customers c on c.id = cc.customer_id
   where (cc.phone_norm = pn or norm_phone_eg(cc.phone) = norm_phone_eg(p_phone))
     and c.shop_id = p_shop and c.is_deleted = false
   order by (cc.phone_norm = pn) desc
   limit 1;

  if cid is null then
    -- Same work as a real check, same answer, same time. The hash is a real
    -- bcrypt hash of a throwaway string, so pgcrypto accepts the salt.
    perform bcrypt_ok(coalesce(p_password, ''), '$2a$10$SfY2JPIrG1WfCaUotWwxJOsZLb88eeMxlqyVVneS27r2/O.c9QztO');
    return jsonb_build_object('error', 'بيانات الدخول غير صحيحة');
  end if;
  if not bcrypt_ok(p_password, h) then
    return jsonb_build_object('error', 'بيانات الدخول غير صحيحة');
  end if;

  -- A real login clears the number's wrong-password count.
  delete from rate_limits where bucket = 'login:phone' and key = coalesce(norm_phone_eg(p_phone), pn);
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $fn$;
revoke all on function cust_login(uuid, text, text) from public;
grant execute on function cust_login(uuid, text, text) to anon, authenticated;

-- ── 3. Signup ───────────────────────────────────────────────────────────────
-- Five per number and twenty per address per ten minutes. The address limit is
-- the looser one on purpose: a shop counter has one address for many real
-- customers, and mobile carriers put thousands of people behind one address.
create or replace function cust_signup(p_shop uuid, p_name text, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare pn text; cid uuid; existing uuid;
begin
  pn := norm_phone(p_phone);
  if not rl_allow('signup:phone', coalesce(norm_phone_eg(p_phone), pn), 5, interval '10 minutes') then
    return jsonb_build_object('error', 'محاولات كتير. استنى شوية وجرب تاني.');
  end if;
  if not rl_allow('signup:ip', req_ip(), 20, interval '10 minutes') then
    return jsonb_build_object('error', 'محاولات كتير. استنى شوية وجرب تاني.');
  end if;

  if pn is null or length(pn) < 8 then
    return jsonb_build_object('error', 'رقم الموبايل غير صحيح');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;

  if exists (select 1 from customer_credentials where norm_phone_eg(phone) = norm_phone_eg(p_phone)) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل. لو الرقم بتاعك ومش قادر تدخل، كلم المحل يحرره.');
  end if;

  select id into existing from customers
   where shop_id = p_shop and is_deleted = false
     and (norm_phone_eg(phone) = norm_phone_eg(p_phone) or phone_norm = pn)
   order by (phone_norm = pn) desc, local_id nulls last
   limit 1;

  if existing is not null then
    insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
    values (existing, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));
    update customers
       set claim_unverified = false,
           name = coalesce(name, nullif(p_name, '')),
           updated_at = now()
     where id = existing;
    return jsonb_build_object('token', new_session(existing), 'customer_id', existing, 'unverified', false);
  end if;

  insert into customers (shop_id, name, phone, phone_norm)
  values (p_shop, nullif(p_name, ''), p_phone, pn) returning id into cid;
  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid, 'unverified', false);
end $fn$;
revoke all on function cust_signup(uuid, text, text, text) from public;
grant execute on function cust_signup(uuid, text, text, text) to anon, authenticated;

-- ── 4. Password reset over WhatsApp ─────────────────────────────────────────
-- The per-customer three-per-hour limit that was already there stays; this adds
-- a per-number and per-address ceiling in front of it, so a stranger cannot use
-- the endpoint to make the shop's phone send messages in a loop.
create or replace function cust_request_wa_code(p_shop uuid, p_phone text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare cid uuid; ph text; recent int;
begin
  -- Always the same answer, allowed or not: nothing here says whether the
  -- number belongs to a customer.
  if not rl_allow('wa_code:phone', coalesce(norm_phone_eg(p_phone), norm_phone(p_phone)), 3, interval '1 hour') then
    return jsonb_build_object('ok', true);
  end if;
  if not rl_allow('wa_code:ip', req_ip(), 20, interval '1 hour') then
    return jsonb_build_object('ok', true);
  end if;

  select id, phone into cid, ph from customers
   where shop_id = p_shop and is_deleted = false
     and norm_phone_eg(phone) = norm_phone_eg(p_phone)
   limit 1;
  if cid is null then return jsonb_build_object('ok', true); end if;
  select count(*) into recent from customer_wa_codes
   where customer_id = cid and created_at > now() - interval '1 hour';
  if recent >= 3 then return jsonb_build_object('ok', true); end if;
  insert into customer_wa_codes (shop_id, customer_id, phone, expires_at)
  values (p_shop, cid, coalesce(ph, p_phone), now() + interval '10 minutes');
  return jsonb_build_object('ok', true);
end $fn$;
revoke all on function cust_request_wa_code(uuid, text) from public;
grant execute on function cust_request_wa_code(uuid, text) to anon, authenticated;

-- Typing the code: the five-wrong-guesses-per-code rule stays, and a number
-- gets ten attempts per quarter hour on top of it.
create or replace function cust_reset_with_wa_code(p_shop uuid, p_phone text, p_code text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare row_id uuid; cid uuid; tries int;
begin
  if not rl_allow('reset:phone', coalesce(norm_phone_eg(p_phone), norm_phone(p_phone)), 10, interval '15 minutes') then
    return jsonb_build_object('error', 'محاولات كتير. استنى شوية وجرب تاني.');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;
  select w.id, w.customer_id, w.attempts into row_id, cid, tries
    from customer_wa_codes w join customers c on c.id = w.customer_id
   where w.shop_id = p_shop and c.is_deleted = false
     and norm_phone_eg(c.phone) = norm_phone_eg(p_phone)
     and w.sent_at is not null and w.used_at is null and w.expires_at > now()
   order by w.created_at desc limit 1;
  if row_id is null then
    return jsonb_build_object('error', 'الكود غير صحيح أو انتهت صلاحيته');
  end if;
  if tries >= 5 then
    update customer_wa_codes set used_at = now() where id = row_id;
    return jsonb_build_object('error', 'الكود اتقفل، اطلب كود جديد');
  end if;
  if not exists (select 1 from customer_wa_codes
                  where id = row_id and code_hash = encode(digest(coalesce(p_code, ''), 'sha256'), 'hex')) then
    update customer_wa_codes set attempts = attempts + 1 where id = row_id;
    return jsonb_build_object('error', 'الكود غير صحيح');
  end if;
  update customer_wa_codes set used_at = now() where id = row_id;
  update customer_credentials set pass_hash = crypt(p_password, gen_salt('bf', 10)) where customer_id = cid;
  delete from customer_sessions where customer_id = cid;
  delete from rate_limits where bucket = 'login:phone' and key = coalesce(norm_phone_eg(p_phone), norm_phone(p_phone));
  return jsonb_build_object('ok', true);
end $fn$;
revoke all on function cust_reset_with_wa_code(uuid, text, text, text) from public;
grant execute on function cust_reset_with_wa_code(uuid, text, text, text) to anon, authenticated;

-- ── 5. Chat ─────────────────────────────────────────────────────────────────
-- Also closes a small leak: a client_id already used by ANOTHER customer made
-- this function return that customer's message id. The idempotency lookup is
-- now scoped to the caller.
create or replace function cust_chat_send(p_token text, p_body text, p_client_id text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare cid uuid; s uuid; new_id uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if coalesce(trim(p_body), '') = '' then return jsonb_build_object('error', 'empty'); end if;
  if not rl_allow('chat:customer', cid::text, 30, interval '1 minute')
     or not rl_allow('chat:hour', cid::text, 300, interval '1 hour') then
    return jsonb_build_object('error', 'بعته رسايل كتير بسرعة. استنى شوية.');
  end if;
  select shop_id into s from customers where id = cid;

  insert into app_chat (id, shop_id, customer_id, from_shop, body, client_id)
  values (gen_random_uuid(), s, cid, false, left(p_body, 2000), p_client_id)
  on conflict (client_id) do nothing
  returning id into new_id;

  return jsonb_build_object('ok', true, 'id', coalesce(new_id, (
    select id from app_chat where client_id = p_client_id and customer_id = cid)));
end $fn$;
revoke all on function cust_chat_send(text, text, text) from public;
grant execute on function cust_chat_send(text, text, text) to anon, authenticated;

-- ── 6. Express request and payment claim ────────────────────────────────────
-- Both put something in front of the shop: an express request shows up as a
-- decision to make, a payment claim as money to check. Neither had a limit.
create or replace function cust_express_request(p_token text, p_invoice uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare cid uuid; st text; dl timestamptz;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if not rl_allow('express:customer', cid::text, 5, interval '1 hour') then
    return jsonb_build_object('error', 'طلبت إكسبريس كتير. كلم المحل.');
  end if;
  select status, delivered_at into st, dl
    from invoices where id = p_invoice and customer_id = cid and is_deleted = false;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  if dl is not null then return jsonb_build_object('error', 'الطلب اتسلّم خلاص'); end if;
  update invoices
     set express_requested_at = now(),
         express_declined_at = null,
         express_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_invoice and customer_id = cid;
  return jsonb_build_object('express_state', 'waiting');
end $fn$;
revoke all on function cust_express_request(text, uuid, text) from public;
grant execute on function cust_express_request(text, uuid, text) to anon, authenticated;

create or replace function cust_pay_claim(p_token text, p_invoice uuid, p_method text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare cid uuid; st text;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if not rl_allow('pay_claim:customer', cid::text, 10, interval '1 hour') then
    return jsonb_build_object('error', 'محاولات كتير. استنى شوية.');
  end if;
  select pay_state into st from invoices where id = p_invoice and customer_id = cid and is_deleted = false;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  if coalesce(st, 'none') = 'paid' then return jsonb_build_object('pay_state', 'paid'); end if;
  update invoices
     set pay_state = 'waiting',
         pay_method = coalesce(nullif(p_method, ''), 'instapay'),
         pay_claimed_at = now()
   where id = p_invoice and customer_id = cid;
  return jsonb_build_object('pay_state', 'waiting');
end $fn$;
revoke all on function cust_pay_claim(text, uuid, text) from public;
grant execute on function cust_pay_claim(text, uuid, text) to anon, authenticated;

-- ── 7. The shop's own door ──────────────────────────────────────────────────
-- The sync token is 32 random bytes, so it is not guessable; this only stops a
-- leaked token (or a bug) from turning into a write loop. 240 a minute is far
-- above what the shop PC does.
--
-- NOTE (applied version): the live shop_push is newer than the definition in
-- the handed-over file - it adopts ids for restored backups and claims the row
-- a customer's signup already made, and it sets claim_unverified. Replacing it
-- with the file's older body would have lost that, so the limit below is added
-- on top of the live definition instead, which is otherwise untouched.
CREATE OR REPLACE FUNCTION public.shop_push(p_shop uuid, p_token text, p_batch jsonb, p_seq bigint DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$ 
declare item jsonb; applied int := 0; r jsonb; ex_id uuid; inv_id uuid; remap jsonb := '[]'::jsonb; adopted boolean := false;
begin
  if not shop_ok(p_shop, p_token) then
    return jsonb_build_object('error', 'unauthorized');
  end if;
  -- v15-016: a leaked token (or a bug) cannot become a write loop.
  if not rl_allow('shop_push', p_shop::text, 240, interval '1 minute') then
    return jsonb_build_object('error', 'too many pushes, slow down');
  end if;
  -- Rows written by the shop are logged as 'shop' so the shop does not pull
  -- its own writes back.
  perform set_config('app.sync_source', 'shop', true);

  for item in select * from jsonb_array_elements(p_batch) loop
    r := item->'row';
    case item->>'table'

    when 'customers' then
      -- A restored backup or a fresh copy of the same shop data arrives with new
      -- uuids but the same local_id. Adopt the id the cloud already knows and tell
      -- the client, instead of failing on the (shop_id, local_id) unique key.
      ex_id := null;
      if (r->>'local_id') is not null then
        select id into ex_id from customers where shop_id = p_shop and local_id = (r->>'local_id')::int;
      end if;
      -- The customer signed up in the app before this shop ever pushed them, so
      -- the cloud made a row with no local_id. Claim that row instead of making a
      -- second one, or the app account would sit on a record with no orders.
      if ex_id is null and (r->>'local_id') is not null then
        select id into ex_id from customers
         where shop_id = p_shop and local_id is null and is_deleted = false
           and norm_phone_eg(phone) = norm_phone_eg(r->>'phone')
         order by updated_at asc
         limit 1;
        if ex_id is not null then adopted := true; end if;
      end if;
      if ex_id is null then ex_id := (r->>'id')::uuid;
      elsif ex_id <> (r->>'id')::uuid then
        remap := remap || jsonb_build_object('table', 'customers', 'local_id', (r->>'local_id')::int, 'id', ex_id);
      end if;
      insert into customers (id, shop_id, local_id, name, phone, phone_norm, points_balance, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'name', r->>'phone',
              norm_phone(r->>'phone'), coalesce((r->>'points_balance')::int,0),
              coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
        -- The adopted row keeps the local_id it was just given, so the next push
        -- finds it by local_id instead of matching the phone again.
        local_id = coalesce(excluded.local_id, customers.local_id),
        name = excluded.name, phone = excluded.phone, phone_norm = excluded.phone_norm,
        points_balance = excluded.points_balance, is_deleted = excluded.is_deleted, updated_at = now();
      -- This row was made by a signup in the app, before this shop ever knew the
      -- number. Now that real orders are about to attach to it, the account has
      -- to prove the phone or anyone who typed that number first would see them.
      if adopted and not coalesce((select phone_verified from customers where id = ex_id), false) then
        update customers set claim_unverified = true where id = ex_id;
      end if;
      adopted := false;

    when 'invoices' then
      ex_id := null;
      if (r->>'local_id') is not null then
        select id into ex_id from invoices where shop_id = p_shop and local_id = (r->>'local_id')::int;
      end if;
      if ex_id is null then ex_id := (r->>'id')::uuid;
      elsif ex_id <> (r->>'id')::uuid then
        remap := remap || jsonb_build_object('table', 'invoices', 'local_id', (r->>'local_id')::int, 'id', ex_id);
      end if;
      insert into invoices (id, shop_id, local_id, invoice_number, customer_id, tailor_name,
        invoice_date, status, qr_token, work_at, ready_at, delivered_at, net_total, amount_paid, remaining,
        is_held, needs_pricing, points_earned, points_redeemed, express_percent, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'invoice_number',
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        r->>'tailor_name', (r->>'invoice_date')::date,
        r->>'status', r->>'qr_token', (r->>'work_at')::timestamptz, (r->>'ready_at')::timestamptz, (r->>'delivered_at')::timestamptz,
        coalesce((r->>'net_total')::numeric,0), coalesce((r->>'amount_paid')::numeric,0),
        coalesce((r->>'remaining')::numeric,0), coalesce((r->>'is_held')::boolean,false),
        coalesce((r->>'needs_pricing')::boolean,false), coalesce((r->>'points_earned')::int,0),
        coalesce((r->>'points_redeemed')::int,0), coalesce((r->>'express_percent')::numeric,0),
        coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
        invoice_number = excluded.invoice_number, customer_id = excluded.customer_id,
        tailor_name = excluded.tailor_name, invoice_date = excluded.invoice_date,
        status = excluded.status, qr_token = excluded.qr_token, work_at = excluded.work_at, ready_at = excluded.ready_at, delivered_at = excluded.delivered_at,
        net_total = excluded.net_total, amount_paid = excluded.amount_paid,
        remaining = excluded.remaining, is_held = excluded.is_held,
        needs_pricing = excluded.needs_pricing, points_earned = excluded.points_earned,
        points_redeemed = excluded.points_redeemed, express_percent = excluded.express_percent,
        is_deleted = excluded.is_deleted,
        updated_at = now();

    when 'invoice_items' then
      -- position is the local item id, so one row per item per invoice: a re-copied
      -- database replaces the item instead of adding a second copy of it.
      delete from invoice_items
       where shop_id = p_shop
         and invoice_id = coalesce(
               (select i.id from invoices i where i.shop_id = p_shop and i.local_id = nullif(r->>'invoice_local_id','')::int),
               (r->>'invoice_id')::uuid)
         and position = coalesce((r->>'position')::int,0)
         and id <> (r->>'id')::uuid;
      insert into invoice_items (id, shop_id, invoice_id, service_name, quantity, position)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select i.id from invoices i where i.shop_id = p_shop and i.local_id = nullif(r->>'invoice_local_id','')::int),
          (r->>'invoice_id')::uuid),
        r->>'service_name',
        coalesce((r->>'quantity')::int,1), coalesce((r->>'position')::int,0))
      on conflict (id) do update set
        service_name = excluded.service_name, quantity = excluded.quantity,
        position = excluded.position;

    when 'customer_notifications' then
      -- The invoice may already be in the cloud under an id the client has not
      -- adopted yet (restored backup, fresh copy of the same shop data), so the
      -- local invoice id wins over the uuid the client invented for it.
      inv_id := nullif(r->>'invoice_id','')::uuid;
      if nullif(r->>'invoice_local_id','') is not null then
        select i.id into ex_id from invoices i
         where i.shop_id = p_shop and i.local_id = (r->>'invoice_local_id')::int;
        if ex_id is not null then inv_id := ex_id; end if;
      end if;
      -- One notification per invoice and title: a re-run or a restored backup
      -- replaces it instead of stacking a second identical one in the app.
      delete from customer_notifications
       where shop_id = p_shop
         and title = r->>'title'
         and invoice_id is not distinct from inv_id
         and id <> (r->>'id')::uuid;
      insert into customer_notifications (id, shop_id, customer_id, invoice_id, title, body, created_at)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        inv_id,
        r->>'title', r->>'body', coalesce((r->>'created_at')::timestamptz, now()))
      on conflict (id) do update set title = excluded.title, body = excluded.body,
        invoice_id = excluded.invoice_id;

    when 'app_chat' then
      insert into app_chat (id, shop_id, customer_id, from_shop, body, client_id, created_at)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        coalesce((r->>'from_shop')::boolean,true), r->>'body', r->>'client_id',
        coalesce((r->>'created_at')::timestamptz, now()))
      on conflict do nothing;

    when 'loyalty_ledger' then
      insert into loyalty_ledger (id, shop_id, customer_id, invoice_id, kind, points, note, created_at)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        nullif(r->>'invoice_id','')::uuid,
        r->>'kind', (r->>'points')::int, r->>'note',
        coalesce((r->>'created_at')::timestamptz, now()))
      on conflict (id) do nothing;

    when 'loyalty_settings' then
      insert into loyalty_settings (shop_id, enabled, egp_per_point)
      values (p_shop, coalesce((r->>'enabled')::boolean,true), coalesce((r->>'egp_per_point')::numeric,10))
      on conflict (shop_id) do update set enabled = excluded.enabled,
                                          egp_per_point = excluded.egp_per_point;

    when 'loyalty_tiers' then
      insert into loyalty_tiers (shop_id, points_required, discount_percent)
      values (p_shop, (r->>'points_required')::int, (r->>'discount_percent')::numeric)
      on conflict (shop_id, points_required) do update set discount_percent = excluded.discount_percent;

    else
      return jsonb_build_object('error', 'unknown table ' || coalesce(item->>'table',''));
    end case;

    applied := applied + 1;
  end loop;

  insert into shop_sync (shop_id, last_push_seq, last_seen_at)
  values (p_shop, p_seq, now())
  on conflict (shop_id) do update set last_seen_at = now(),
    last_push_seq = greatest(coalesce(shop_sync.last_push_seq, 0), p_seq);

  perform set_config('app.sync_source', '', true);
  return jsonb_build_object('applied', applied, 'remap', remap);
end  $function$
;
revoke all on function shop_push(uuid, text, jsonb, bigint) from public;
grant execute on function shop_push(uuid, text, jsonb, bigint) to anon;

-- ── 8. Close the two helpers the public key could call ──────────────────────
-- norm_phone and bcrypt_ok are internal. bcrypt_ok in particular ran a full
-- bcrypt compare for anyone holding the app's public key: free CPU on demand.
revoke all on function public.norm_phone(text) from public, anon, authenticated;
revoke all on function public.norm_phone_eg(text) from public, anon, authenticated;
revoke all on function public.bcrypt_ok(text, text) from public, anon, authenticated;
-- They are called from inside security-definer functions, which run as the
-- owner, so nothing above loses access to them.

commit;

-- ============================================================================
-- To run it: Supabase dashboard -> SQL Editor -> New query -> paste this file ->
-- Run. It is one transaction: if any statement fails, nothing is applied.
-- To undo it: drop the rate_limits table and re-run the cust_* definitions from
-- v15-005/v15-007/v15-010/v15-011/v15-013, which is what this file replaced.
-- ============================================================================
