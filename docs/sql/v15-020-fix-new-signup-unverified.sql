-- Fix: new customers signing up in the customer app before their first shop invoice
-- were created with the column default claim_unverified = true, which caused
-- cust_orders() (if customer_unverified(cid) then return '[]') to hide ALL of their
-- invoices even after the shop created and synced them (while chat still worked).
--
-- Apply once in Supabase SQL Editor for project tayemwnxizkldegzvprc.

-- 1. Unblock every customer currently stuck with claim_unverified = true
update customers
   set claim_unverified = false,
       updated_at = now()
 where claim_unverified = true;

-- 2. Make the column default false so new signups are never blocked by default
alter table customers
  alter column claim_unverified set default false;

-- 3. Ensure cust_signup explicitly writes claim_unverified = false for brand-new signups too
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

  insert into customers (shop_id, name, phone, phone_norm, claim_unverified)
  values (p_shop, nullif(p_name, ''), p_phone, pn, false) returning id into cid;
  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid, 'unverified', false);
end $$;

grant execute on function cust_signup(uuid, text, text, text) to anon, authenticated;
