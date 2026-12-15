-- No verification code gate.
--
-- He decided the code step goes: a customer signs up with phone and password and
-- sees their own orders, points and chat straight away. First registration for a
-- number owns that number, and the shop is the one who releases a mistake.
--
-- What still holds: every read is scoped to the logged-in account's own phone.
-- No account, no data. A bare typed number returns nothing.
--
-- Applied to project tayemwnxizkldegzvprc on 2026-12-15.

drop function if exists cust_signup(uuid, text, text, text);
create or replace function cust_signup(p_shop uuid, p_name text, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; existing uuid;
begin
  pn := norm_phone(p_phone);
  if pn is null or length(pn) < 8 then
    return jsonb_build_object('error', 'رقم الموبايل غير صحيح');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;

  -- First registration owns the number. If a credential already exists the
  -- number belongs to an account, and only the shop can release it.
  if exists (select 1 from customer_credentials where norm_phone_eg(phone) = norm_phone_eg(p_phone)) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل. لو الرقم بتاعك ومش قادر تدخل، كلم المحل يحرره.');
  end if;

  select id into existing from customers
   where shop_id = p_shop and is_deleted = false
     and (norm_phone_eg(phone) = norm_phone_eg(p_phone) or phone_norm = pn)
   order by (phone_norm = pn) desc, local_id nulls last
   limit 1;

  if existing is not null then
    -- The shop's own customer: the account opens on the spot, no code, and the
    -- number's own data is what the account sees.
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
end $$;

-- Anyone already stuck behind the old gate is unblocked by the same decision.
update customers set claim_unverified = false where claim_unverified = true;

-- The shop releases a number that was claimed wrongly: the credential goes, the
-- customer row and its invoices stay, and the right person can register again.
create or replace function shop_release_phone(p_shop uuid, p_token text, p_customer uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare removed int;
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  if not exists (select 1 from customers where id = p_customer and shop_id = p_shop) then
    return jsonb_build_object('error', 'العميل مش تابع للمحل ده');
  end if;
  delete from customer_credentials where customer_id = p_customer;
  get diagnostics removed = row_count;
  delete from customer_sessions where customer_id = p_customer;
  delete from customer_wa_pending where customer_id = p_customer;
  delete from customer_wa_codes where customer_id = p_customer;
  return jsonb_build_object('released', removed > 0);
end $$;

revoke all on function shop_release_phone(uuid, text, uuid) from public;
grant execute on function shop_release_phone(uuid, text, uuid) to anon, authenticated;
