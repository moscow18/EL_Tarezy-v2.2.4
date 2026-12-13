-- Password reset over the WhatsApp channel the shop already uses.
--
-- The customer asks from the app; the shop PC picks the request up on its next
-- sync, makes a 6-digit code itself, sends it from the shop's own WhatsApp and
-- pushes back only the code's hash. The plaintext code never reaches the cloud.
-- Then the customer types the code and a new password.
--
-- A code dies after 10 minutes, works once, and dies after five wrong guesses.
-- A request is only created for a phone that belongs to a real customer of that
-- shop, but the app is told the same thing either way, so it cannot be used to
-- find out which numbers the shop has.
create table if not exists customer_wa_codes (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null,
  customer_id uuid not null references customers(id) on delete cascade,
  phone       text not null,          -- where the shop should send
  code_hash   text,                   -- filled by the shop once it has sent the code
  expires_at  timestamptz not null,
  used_at     timestamptz,
  attempts    int not null default 0,
  sent_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists customer_wa_codes_cust_idx on customer_wa_codes (customer_id, created_at desc);
create index if not exists customer_wa_codes_pending_idx on customer_wa_codes (shop_id, sent_at) where sent_at is null;
alter table customer_wa_codes enable row level security;
revoke all on customer_wa_codes from anon, authenticated;

-- Called by the app. Always the same answer, whatever the number.
create or replace function cust_request_wa_code(p_shop uuid, p_phone text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; ph text; recent int;
begin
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
end $$;
grant execute on function cust_request_wa_code(uuid, text) to anon, authenticated;

-- Called by the shop PC: what still needs a code, then the hash once sent.
create or replace function shop_pull_wa_codes(p_shop uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  return jsonb_build_object('codes', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'phone', w.phone, 'name', c.name,
                                        'requested_at', w.created_at) order by w.created_at)
      from customer_wa_codes w join customers c on c.id = w.customer_id
     where w.shop_id = p_shop and w.sent_at is null and w.expires_at > now()
  ), '[]'::jsonb));
end $$;
revoke all on function shop_pull_wa_codes(uuid, text) from public, anon, authenticated;
grant execute on function shop_pull_wa_codes(uuid, text) to anon, authenticated;

create or replace function shop_set_wa_code(p_shop uuid, p_token text, p_id uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  update customer_wa_codes set code_hash = p_hash, sent_at = now()
   where id = p_id and shop_id = p_shop and sent_at is null;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function shop_set_wa_code(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function shop_set_wa_code(uuid, text, uuid, text) to anon, authenticated;

-- Called by the app with the code the customer received.
create or replace function cust_reset_with_wa_code(p_shop uuid, p_phone text, p_code text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare row_id uuid; cid uuid; tries int;
begin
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
  return jsonb_build_object('ok', true);
end $$;
grant execute on function cust_reset_with_wa_code(uuid, text, text, text) to anon, authenticated;

-- The email path is gone: no Resend, no domain. Drop what was built for it so
-- nothing on the branch carries a provider dependency nobody uses.
drop function if exists cust_set_email(text, text);
drop function if exists cust_reset_password(text, text);
drop function if exists cust_make_reset_token(text);
drop table if exists customer_email_tokens;
alter table customers drop column if exists email;
alter table customer_credentials drop column if exists email;
