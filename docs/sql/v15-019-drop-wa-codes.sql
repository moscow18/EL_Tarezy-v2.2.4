-- v15-019: the WhatsApp code flow is gone.
--
-- The customer app no longer asks for a code (no "نسيت كلمة المرور" step, no code
-- screen) and the shop has no كود button any more, so the functions behind them
-- and the two tables they used go with them.
--
-- Kept on purpose:
--   * rl_allow / the rate_limits table: signup and login are still rate limited.
--   * the receipt-QR account linking, behind its own shop switch.
--
-- Order matters: shop_release_phone deletes from the code tables, so it is
-- rebuilt without them before they are dropped. It still does what it did for
-- the shop: clears the app registration for a number whose owner got it wrong,
-- while the customer row and its invoices stay.

begin;

create or replace function shop_release_phone(p_shop uuid, p_token text, p_customer uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare removed int;
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  if not exists (select 1 from customers where id = p_customer and shop_id = p_shop) then
    return jsonb_build_object('error', 'العميل مش تابع للمحل ده');
  end if;
  delete from customer_credentials where customer_id = p_customer;
  get diagnostics removed = row_count;
  delete from customer_sessions where customer_id = p_customer;
  return jsonb_build_object('released', removed > 0);
end $function$;

grant execute on function shop_release_phone(uuid, text, uuid) to anon, authenticated;

drop function if exists cust_request_wa_code(uuid, text);
drop function if exists cust_reset_with_wa_code(uuid, text, text, text);
drop function if exists cust_verify_signup(uuid, text, text);
drop function if exists shop_pull_wa_codes(uuid, text);
drop function if exists shop_set_wa_code(uuid, text, uuid, text);

drop table if exists customer_wa_codes;
drop table if exists customer_wa_pending;

commit;
