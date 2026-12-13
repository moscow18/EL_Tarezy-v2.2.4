-- Email on the customer account, and a password reset by email.
--
-- The account still belongs to the shop's customer row and is still matched by
-- the phone number. An email is an extra way to sign in and the only way to get
-- a new password by mail; it proves control of the mailbox, not of the phone.
alter table customers add column if not exists email text;
alter table customer_credentials add column if not exists email text;
create unique index if not exists customer_credentials_email_idx
  on customer_credentials (lower(email)) where email is not null;

-- Single-use reset tokens. Only the hash is stored, so a leak of this table
-- cannot be turned into a working link.
create table if not exists customer_email_tokens (
  id          uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  token_hash  text not null,
  kind        text not null default 'reset',   -- reset | verify
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists customer_email_tokens_cust_idx on customer_email_tokens (customer_id, created_at desc);
alter table customer_email_tokens enable row level security;
revoke all on customer_email_tokens from anon, authenticated;

-- Signup now takes an optional email. Dropped first because adding a parameter
-- would otherwise leave two overloads and make a four-argument call ambiguous.
drop function if exists cust_signup(uuid, text, text, text);
create or replace function cust_signup(p_shop uuid, p_name text, p_phone text, p_password text, p_email text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; existing uuid; em text;
begin
  pn := norm_phone(p_phone);
  em := nullif(lower(btrim(coalesce(p_email, ''))), '');
  if pn is null or length(pn) < 8 then
    return jsonb_build_object('error', 'رقم الموبايل غير صحيح');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;
  if em is not null and em !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return jsonb_build_object('error', 'الإيميل غير صحيح');
  end if;
  if em is not null and exists (select 1 from customer_credentials where lower(email) = em) then
    return jsonb_build_object('error', 'الإيميل ده مستخدم بالفعل');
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
    cid := existing;
    update customers set name = coalesce(nullif(p_name,''), name),
                         email = coalesce(email, em), updated_at = now() where id = cid;
  else
    insert into customers (shop_id, name, phone, phone_norm, email)
    values (p_shop, nullif(p_name,''), p_phone, pn, em) returning id into cid;
  end if;

  if exists (select 1 from customer_credentials where customer_id = cid) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل');
  end if;

  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash, email)
  values (cid, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)), em);

  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;
grant execute on function cust_signup(uuid, text, text, text, text) to anon, authenticated;

-- The signed-in customer adds or changes their email.
create or replace function cust_set_email(p_token text, p_email text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; em text;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  em := nullif(lower(btrim(coalesce(p_email, ''))), '');
  if em is null or em !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return jsonb_build_object('error', 'الإيميل غير صحيح');
  end if;
  if exists (select 1 from customer_credentials where lower(email) = em and customer_id <> cid) then
    return jsonb_build_object('error', 'الإيميل ده مستخدم بالفعل');
  end if;
  update customers set email = em, updated_at = now() where id = cid;
  update customer_credentials set email = em where customer_id = cid;
  return jsonb_build_object('ok', true, 'email', em);
end $$;
grant execute on function cust_set_email(text, text) to anon, authenticated;

-- ── Password reset ──────────────────────────────────────────────────────────
-- Two halves. The first is called only by the server (service role): it decides
-- who gets a token and hands the plaintext token back to the sender. The second
-- is callable by the app: it takes a token and a new password.

create or replace function cust_make_reset_token(p_identifier text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; em text; t text; recent int;
begin
  select c.id, coalesce(nullif(cc.email,''), nullif(c.email,'')) into cid, em
    from customers c left join customer_credentials cc on cc.customer_id = c.id
   where c.is_deleted = false
     and (norm_phone_eg(c.phone) = norm_phone_eg(p_identifier)
          or lower(coalesce(cc.email,'')) = lower(btrim(p_identifier))
          or lower(coalesce(c.email,'')) = lower(btrim(p_identifier)))
   limit 1;
  if cid is null or em is null then
    return jsonb_build_object('ok', true);          -- say nothing about who exists
  end if;
  -- Three requests an hour per customer is plenty and stops a mailbox being used
  -- as a weapon against its owner.
  select count(*) into recent from customer_email_tokens
   where customer_id = cid and created_at > now() - interval '1 hour';
  if recent >= 3 then
    return jsonb_build_object('ok', true);
  end if;
  t := encode(gen_random_bytes(32), 'hex');
  insert into customer_email_tokens (customer_id, token_hash, kind, expires_at)
  values (cid, encode(digest(t, 'sha256'), 'hex'), 'reset', now() + interval '30 minutes');
  return jsonb_build_object('ok', true, 'token', t, 'email', em, 'customer_id', cid);
end $$;
revoke all on function cust_make_reset_token(text) from public, anon, authenticated;

create or replace function cust_reset_password(p_token text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid;
begin
  if length(coalesce(p_password,'')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;
  if p_token is null or length(p_token) < 20 then
    return jsonb_build_object('error', 'اللينك غير صحيح أو انتهت صلاحيته');
  end if;
  select customer_id into cid from customer_email_tokens
   where token_hash = encode(digest(p_token, 'sha256'), 'hex')
     and used_at is null and expires_at > now()
   limit 1;
  if cid is null then
    return jsonb_build_object('error', 'اللينك غير صحيح أو انتهت صلاحيته');
  end if;
  update customer_credentials
     set pass_hash = crypt(p_password, gen_salt('bf', 10))
   where customer_id = cid;
  update customer_email_tokens set used_at = now()
   where customer_id = cid and token_hash = encode(digest(p_token, 'sha256'), 'hex');
  -- Every session opened with the old password ends here.
  delete from customer_sessions where customer_id = cid;
  return jsonb_build_object('ok', true);
end $$;
grant execute on function cust_reset_password(text, text) to anon, authenticated;
