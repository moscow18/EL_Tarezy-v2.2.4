-- Signup has to prove the phone before it can attach to an existing customer.
--
-- Until now anyone who knew an unclaimed customer's number could sign up with it
-- and land on that customer's orders, points and chat. Now:
--   * a number the shop has never seen still signs up immediately (nothing to
--     steal, so no code needed);
--   * a number that belongs to one of the shop's customers gets NO account until
--     the shop sends a code to that number over WhatsApp and the customer types
--     it back. Same code machinery as the password reset, different message.
alter table customer_wa_codes add column if not exists kind text not null default 'reset';

-- The password of a claim waiting for its code.
create table if not exists customer_wa_pending (
  shop_id     uuid not null,
  customer_id uuid not null references customers(id) on delete cascade,
  phone       text not null,
  pass_hash   text not null,
  name        text,
  created_at  timestamptz not null default now(),
  primary key (shop_id, customer_id)
);
alter table customer_wa_pending enable row level security;
revoke all on customer_wa_pending from anon, authenticated;


-- Signup: create the account straight away only when the phone is unknown.
drop function if exists cust_signup(uuid, text, text, text, text);
drop function if exists cust_signup(uuid, text, text, text);
create or replace function cust_signup(p_shop uuid, p_name text, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; existing uuid; recent int;
begin
  pn := norm_phone(p_phone);
  if pn is null or length(pn) < 8 then
    return jsonb_build_object('error', 'رقم الموبايل غير صحيح');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;
  if exists (select 1 from customer_credentials where norm_phone_eg(phone) = norm_phone_eg(p_phone)) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل');
  end if;

  select id into existing from customers
   where shop_id = p_shop and is_deleted = false
     and (norm_phone_eg(phone) = norm_phone_eg(p_phone) or phone_norm = pn)
   order by (phone_norm = pn) desc, local_id nulls last
   limit 1;

  if existing is not null then
    -- The shop already has this customer. Prove the phone first: nothing is
    -- created and no data is returned until the code comes back.
    select count(*) into recent from customer_wa_codes
     where customer_id = existing and kind = 'signup' and created_at > now() - interval '1 hour';
    if recent < 3 then
      insert into customer_wa_codes (shop_id, customer_id, phone, expires_at, kind)
      values (p_shop, existing, p_phone, now() + interval '10 minutes', 'signup');
    end if;
    -- The password is kept only as a hash until the code is confirmed, so a
    -- failed claim leaves nothing behind.
    insert into customer_wa_pending (shop_id, customer_id, phone, pass_hash, name)
    values (p_shop, existing, p_phone, crypt(p_password, gen_salt('bf', 10)), nullif(p_name, ''))
    on conflict (shop_id, customer_id) do update
      set pass_hash = excluded.pass_hash, name = coalesce(excluded.name, customer_wa_pending.name),
          created_at = now();
    return jsonb_build_object('pending', true, 'message', 'هيوصلك كود على واتساب من المحل لتأكيد رقمك');
  end if;

  insert into customers (shop_id, name, phone, phone_norm)
  values (p_shop, nullif(p_name, ''), p_phone, pn) returning id into cid;
  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;
grant execute on function cust_signup(uuid, text, text, text) to anon, authenticated;

-- The customer types the code the shop sent: the account is created on the
-- customer's own record and the pending row is thrown away.
create or replace function cust_verify_signup(p_shop uuid, p_phone text, p_code text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare row_id uuid; cid uuid; tries int; pend record;
begin
  select w.id, w.customer_id, w.attempts into row_id, cid, tries
    from customer_wa_codes w join customers c on c.id = w.customer_id
   where w.shop_id = p_shop and w.kind = 'signup' and c.is_deleted = false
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
  select * into pend from customer_wa_pending where shop_id = p_shop and customer_id = cid;
  if pend is null then
    return jsonb_build_object('error', 'الطلب انتهت صلاحيته، سجل تاني');
  end if;
  if exists (select 1 from customer_credentials where customer_id = cid) then
    delete from customer_wa_pending where shop_id = p_shop and customer_id = cid;
    return jsonb_build_object('error', 'الرقم مسجل بالفعل، ادخل بكلمة المرور');
  end if;
  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, pend.phone, coalesce(norm_phone_eg(pend.phone), norm_phone_eg(p_phone)), pend.pass_hash);
  update customers set name = coalesce(name, pend.name), updated_at = now() where id = cid;
  update customer_wa_codes set used_at = now() where id = row_id;
  delete from customer_wa_pending where shop_id = p_shop and customer_id = cid;
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;
grant execute on function cust_verify_signup(uuid, text, text) to anon, authenticated;

-- The shop needs to know which message to send.
create or replace function shop_pull_wa_codes(p_shop uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  return jsonb_build_object('codes', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'phone', w.phone, 'name', c.name,
                                        'kind', w.kind, 'requested_at', w.created_at) order by w.created_at)
      from customer_wa_codes w join customers c on c.id = w.customer_id
     where w.shop_id = p_shop and w.sent_at is null and w.expires_at > now()
  ), '[]'::jsonb));
end $$;
revoke all on function shop_pull_wa_codes(uuid, text) from public, anon, authenticated;
grant execute on function shop_pull_wa_codes(uuid, text) to anon, authenticated;
