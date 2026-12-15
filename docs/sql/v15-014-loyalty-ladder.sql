-- The discount ladder, on the customer's side.
--
-- The rung is the customer's use count: 10%, then 20%, then 30%, then back to
-- 10%. Using it never spends a point. The shop keeps the count; this carries it
-- to the cloud so the customer's own screen can say it was used, and which rung
-- comes next.
--
-- Additive only. Existing customers start at zero uses.
alter table customers add column if not exists loyalty_use_count integer default 0;

-- The shop publishes each customer's use count. Only the shop can.
create or replace function shop_set_ladder(p_shop uuid, p_token text, p_customer uuid, p_uses integer)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  update customers set loyalty_use_count = greatest(0, coalesce(p_uses, 0))
   where id = p_customer and shop_id = p_shop;
  if not found then return jsonb_build_object('error', 'العميل مش موجود'); end if;
  return jsonb_build_object('ok', true, 'loyalty_use_count', greatest(0, coalesce(p_uses, 0)));
end $$;

-- What the customer's screen shows: the rung he is on, and the next one.
create or replace function cust_me(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; r jsonb; unv boolean; s uuid; uses int; tiers numeric[]; pct numeric; nxt numeric;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  unv := customer_unverified(cid);
  select shop_id into s from customers where id = cid;
  select coalesce(loyalty_use_count, 0) into uses from customers where id = cid;
  select array_agg(discount_percent order by points_required) into tiers from loyalty_tiers;
  if tiers is not null and array_length(tiers, 1) > 0 then
    pct := tiers[(uses % array_length(tiers, 1)) + 1];
    nxt := tiers[((uses + 1) % array_length(tiers, 1)) + 1];
  end if;
  select jsonb_build_object('id', id, 'name', name, 'phone', phone,
                            'points_balance', case when unv then 0 else coalesce(points_balance,0) end,
                            'unverified', coalesce(claim_unverified, false),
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

revoke all on function shop_set_ladder(uuid, text, uuid, integer) from public;
grant execute on function shop_set_ladder(uuid, text, uuid, integer) to anon, authenticated;
