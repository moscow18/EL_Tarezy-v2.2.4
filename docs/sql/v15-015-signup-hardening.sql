-- Signup hardening, and the receipt link behind a switch that is OFF by default.
--
-- Tonight's hole: with the code gate gone, whoever registers a phone number
-- first owns it, including a stranger who only knows the number. This file does
-- two things that are safe to apply as they are, and one thing that waits for
-- the shop's decision.
--
-- Safe, always on:
--   1. cust_signup is rate limited per phone and per IP.
--   2. every session records the IP and the device it was created from, so the
--      next audit can answer "who logged in" and not only "which number".
--
-- Behind shops.link_requires_receipt (default false, nothing changes until it is
-- switched on):
--   3. signing up over a number that already belongs to a shop customer creates
--      an EMPTY account and offers one action, امسح كود الفاتورة: the QR already
--      printed on the receipt, or the invoice number typed from it. A stranger
--      who only knows a phone number gets an account with nothing in it.
--
-- Applied to project tayemwnxizkldegzvprc: NOT YET. This file is on the branch.

-- ── 1. sessions carry who and where ──────────────────────────────────────────
alter table customer_sessions add column if not exists ip text;
alter table customer_sessions add column if not exists device text;

-- The request headers are the only place an IP reaches Postgres, so they are
-- read once here and never trusted for anything but the record.
create or replace function req_ip() returns text language sql stable as $$
  select nullif(btrim(split_part(coalesce(
    (nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for'), ''), ',', 1)), '')
$$;
create or replace function req_device() returns text language sql stable as $$
  select left(coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'user-agent', ''), 200)
$$;

create or replace function new_session(p_customer uuid)
returns text language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare t text;
begin
  t := encode(gen_random_bytes(32), 'hex');
  insert into customer_sessions (token_hash, customer_id, expires_at, ip, device)
  values (encode(digest(t, 'sha256'), 'hex'), p_customer, now() + interval '30 days', req_ip(), req_device());
  return t;
end $$;

-- ── 2. rate limiting ─────────────────────────────────────────────────────────
create table if not exists signup_attempts (
  id bigserial primary key,
  phone_norm text,
  ip text,
  at timestamptz not null default now(),
  allowed boolean not null default true
);
create index if not exists idx_signup_attempts_phone on signup_attempts (phone_norm, at desc);
create index if not exists idx_signup_attempts_ip on signup_attempts (ip, at desc);

-- Five tries per number per ten minutes, twenty per address. A shop counter has
-- one address for many real customers, so the address limit is the looser one.
create or replace function signup_allowed(p_phone_norm text) returns boolean
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare addr text; by_phone int; by_ip int;
begin
  addr := req_ip();
  select count(*) into by_phone from signup_attempts
   where phone_norm = p_phone_norm and at > now() - interval '10 minutes';
  select count(*) into by_ip from signup_attempts
   where signup_attempts.ip is not distinct from addr and at > now() - interval '10 minutes';
  return by_phone < 5 and by_ip < 20;
end $$;

-- ── 3. the switch ───────────────────────────────────────────────────────────
alter table shops add column if not exists link_requires_receipt boolean not null default false;
-- Where an empty account remembers the number it must prove it holds.
alter table customers add column if not exists pending_link_phone text;

-- Signup: same inputs, same no-code promise. What changes is only what an
-- account gets when the number already belongs to someone the shop knows.
drop function if exists cust_signup(uuid, text, text, text);
create or replace function cust_signup(p_shop uuid, p_name text, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; existing uuid; ip text; link boolean;
begin
  pn := norm_phone(p_phone);
  ip := req_ip();
  if pn is null or length(pn) < 8 then
    return jsonb_build_object('error', 'رقم الموبايل غير صحيح');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;
  if not signup_allowed(coalesce(norm_phone_eg(p_phone), pn)) then
    insert into signup_attempts (phone_norm, ip, allowed) values (coalesce(norm_phone_eg(p_phone), pn), ip, false);
    return jsonb_build_object('error', 'محاولات كتير على الرقم ده. استنى شوية وجرب تاني.');
  end if;
  insert into signup_attempts (phone_norm, ip, allowed) values (coalesce(norm_phone_eg(p_phone), pn), ip, true);

  if exists (select 1 from customer_credentials where norm_phone_eg(phone) = norm_phone_eg(p_phone)) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل. لو الرقم بتاعك ومش قادر تدخل، كلم المحل يحرره.');
  end if;

  select link_requires_receipt into link from shops where shop_id = p_shop;

  select id into existing from customers
   where shop_id = p_shop and is_deleted = false
     and (norm_phone_eg(phone) = norm_phone_eg(p_phone) or phone_norm = pn)
   order by (phone_norm = pn) desc, local_id nulls last
   limit 1;

  if existing is not null and not coalesce(link, false) then
    -- The switch is off: exactly tonight's behaviour, nothing to relearn.
    insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
    values (existing, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));
    update customers set claim_unverified = false, name = coalesce(name, nullif(p_name, '')), updated_at = now()
     where id = existing;
    return jsonb_build_object('token', new_session(existing), 'customer_id', existing,
                              'unverified', false, 'pending_link', false);
  end if;

  -- Either nobody at the shop has this number, or the switch is on and the
  -- account starts empty until the receipt in the customer's hand says whose it
  -- is. Both paths create the same kind of row.
  insert into customers (shop_id, name, phone, phone_norm, pending_link_phone)
  values (p_shop, nullif(p_name, ''), p_phone, pn, case when existing is not null then coalesce(norm_phone_eg(p_phone), pn) else null end)
  returning id into cid;
  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid,
                            'unverified', false, 'pending_link', existing is not null);
end $$;

-- The one action: the code printed on the receipt. It proves the account holds
-- the paper, which is the thing a stranger with only a phone number does not.
create or replace function cust_link_receipt(p_token text, p_code text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; want text; real_id uuid; inv uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select pending_link_phone into want from customers where id = cid;
  if want is null then return jsonb_build_object('ok', true, 'already', true); end if;

  -- The QR token is the code on the receipt; the invoice number is what a
  -- customer reads off it when the camera is not at hand.
  select i.id, i.customer_id into inv, real_id
    from invoices i join customers c on c.id = i.customer_id
   where i.is_deleted = false
     and (i.qr_token = btrim(coalesce(p_code, '')) or upper(btrim(coalesce(p_code, ''))) = upper(i.invoice_number))
     and norm_phone_eg(c.phone) = want
   order by i.invoice_date desc, i.local_id desc
   limit 1;

  if real_id is null then
    return jsonb_build_object('error', 'مش لاقي فاتورة بالكود ده على الرقم اللي سجلت بيه');
  end if;
  if real_id = cid then return jsonb_build_object('ok', true, 'already', true); end if;

  -- The account becomes the shop's own customer: the credential and the session
  -- move, and the empty row is removed.
  update customer_credentials set customer_id = real_id where customer_id = cid;
  update customer_sessions set customer_id = real_id where customer_id = cid;
  update customers set pending_link_phone = null where id = real_id;
  delete from customers where id = cid;
  return jsonb_build_object('ok', true, 'customer_id', real_id);
end $$;

-- The app has to know, on its own order screen, that this account is waiting for
-- the receipt. One field, nothing else changes.
create or replace function cust_me(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; r jsonb; unv boolean; s uuid; uses int; tiers numeric[]; pct numeric; nxt numeric; pend boolean;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  unv := customer_unverified(cid);
  select shop_id, (pending_link_phone is not null) into s, pend from customers where id = cid;
  select coalesce(loyalty_use_count, 0) into uses from customers where id = cid;
  select array_agg(discount_percent order by points_required) into tiers from loyalty_tiers;
  if tiers is not null and array_length(tiers, 1) > 0 then
    pct := tiers[(uses % array_length(tiers, 1)) + 1];
    nxt := tiers[((uses + 1) % array_length(tiers, 1)) + 1];
  end if;
  select jsonb_build_object('id', id, 'name', name, 'phone', phone,
                            'points_balance', case when unv then 0 else coalesce(points_balance,0) end,
                            'unverified', coalesce(claim_unverified, false),
                            'pending_link', coalesce(pend, false),
                            'loyalty_use_count', uses,
                            'ladder', case when pct is null then null else jsonb_build_object(
                              'current_percent', pct, 'next_percent', nxt,
                              'rung', (uses % array_length(tiers,1)) + 1, 'of', array_length(tiers,1)) end,
                            'shop', coalesce((
                              select jsonb_build_object('instapay_ipa', instapay_ipa, 'wallet_number', wallet_number)
                              from shops where shop_id = s), '{}'::jsonb))
    into r from customers where id = cid;
  return r;
end $$;

revoke all on function cust_link_receipt(text, text) from public;
grant execute on function cust_link_receipt(text, text) to anon, authenticated;
revoke all on function cust_signup(uuid, text, text, text) from public;
grant execute on function cust_signup(uuid, text, text, text) to anon, authenticated;
