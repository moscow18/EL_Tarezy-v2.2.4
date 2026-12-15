begin;
create or replace function public.shop_set_pay_details(p_shop uuid, p_token text, p_instapay text, p_wallet text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  -- v15-018: an empty value means "I have nothing to say about this field",
  -- not "erase what is in the cloud". A fresh install with an empty settings
  -- row used to wipe the shop's handle and number on its first push.
  update shops set instapay_ipa  = coalesce(nullif(btrim(coalesce(p_instapay,'')), ''), instapay_ipa),
                   wallet_number = coalesce(nullif(btrim(coalesce(p_wallet,'')), ''), wallet_number)
   where shop_id = p_shop;
  return jsonb_build_object('ok', true);
end $fn$;
revoke all on function public.shop_set_pay_details(uuid, text, text, text) from public;
grant execute on function public.shop_set_pay_details(uuid, text, text, text) to anon, authenticated;
commit;
