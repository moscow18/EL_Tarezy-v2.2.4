-- Express payment: where the customer sends the money, and what the shop sees.
--
-- The address is the shop's own setting (company_settings.instapay_ipa), pushed
-- here by the shop's sync. The customer app never carries an address of its own.
alter table shops add column if not exists instapay_ipa text;
alter table shops add column if not exists wallet_number text;

-- The shop publishes its collection details; only the shop can, with its token.
create or replace function shop_set_pay_details(p_shop uuid, p_token text, p_instapay text, p_wallet text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  update shops set instapay_ipa = nullif(btrim(coalesce(p_instapay,'')), ''),
                   wallet_number = nullif(btrim(coalesce(p_wallet,'')), '')
   where shop_id = p_shop;
  return jsonb_build_object('ok', true);
end $$;

-- The customer's account now carries the shop's collection details, so the
-- payment card can show where to send the money.
create or replace function cust_me(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; r jsonb; unv boolean; s uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  unv := customer_unverified(cid);
  select shop_id into s from customers where id = cid;
  select jsonb_build_object('id', id, 'name', name, 'phone', phone,
                            'points_balance', case when unv then 0 else coalesce(points_balance,0) end,
                            'unverified', coalesce(claim_unverified, false),
                            'shop', coalesce((
                              select jsonb_build_object('instapay_ipa', instapay_ipa, 'wallet_number', wallet_number)
                              from shops where shop_id = s), '{}'::jsonb))
    into r from customers where id = cid;
  return r;
end $$;

-- What the shop has to confirm: orders where the customer said they paid.
create or replace function shop_pending_payments(p_shop uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'invoice_number', i.invoice_number, 'customer_name', c.name, 'customer_phone', c.phone,
      'net_total', i.net_total, 'pay_method', i.pay_method, 'pay_claimed_at', i.pay_claimed_at
    ) order by i.pay_claimed_at)
    from invoices i left join customers c on c.id = i.customer_id
    where i.shop_id = p_shop and i.pay_state = 'waiting' and i.is_deleted = false
  ), '[]'::jsonb);
end $$;

revoke all on function shop_set_pay_details(uuid, text, text, text) from public;
grant execute on function shop_set_pay_details(uuid, text, text, text) to anon, authenticated;
revoke all on function shop_pending_payments(uuid, text) from public;
grant execute on function shop_pending_payments(uuid, text) to anon, authenticated;
