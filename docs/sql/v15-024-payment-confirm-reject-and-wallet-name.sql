-- v15-024: Payment rejection with reason, remaining amount on pending claims,
-- and Vodafone Cash wallet holder name.
--
-- Additive & idempotent. Safe to run on an existing Supabase project.

alter table shops add column if not exists wallet_name text default 'محمود محمد خليل';
alter table invoices add column if not exists pay_reject_reason text;
alter table invoices add column if not exists pay_rejected_at timestamptz;

-- Publish payment collection details (including wallet holder name).
create or replace function shop_set_pay_details(
  p_shop uuid,
  p_token text,
  p_instapay text,
  p_wallet text,
  p_wallet_name text default null
)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  update shops
     set instapay_ipa = nullif(btrim(coalesce(p_instapay, '')), ''),
         wallet_number = nullif(btrim(coalesce(p_wallet, '')), ''),
         wallet_name = coalesce(nullif(btrim(coalesce(p_wallet_name, '')), ''), wallet_name, 'محمود محمد خليل')
   where shop_id = p_shop;
  return jsonb_build_object('ok', true);
end $$;

-- Customer account carries wallet_name alongside wallet_number and instapay_ipa.
create or replace function cust_me(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; r jsonb; unv boolean; s uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  unv := customer_unverified(cid);
  select shop_id into s from customers where id = cid;
  select jsonb_build_object(
      'id', id, 'name', name, 'phone', phone,
      'points_balance', case when unv then 0 else coalesce(points_balance, 0) end,
      'unverified', coalesce(claim_unverified, false),
      'shop', coalesce((
        select jsonb_build_object(
          'instapay_ipa', instapay_ipa,
          'wallet_number', wallet_number,
          'wallet_name', coalesce(nullif(btrim(wallet_name), ''), 'محمود محمد خليل')
        )
        from shops where shop_id = s), '{}'::jsonb)
    )
    into r from customers where id = cid;
  return r;
end $$;

-- Customer orders include pay_reject_reason & pay_rejected_at so rejected
-- claims display the shop's reason and allow re-submitting.
create or replace function cust_orders(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; s uuid; rs text[];
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if customer_unverified(cid) then return '[]'::jsonb; end if;
  select shop_id into s from customers where id = cid;
  select ready_statuses into rs from shops where shop_id = s;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'invoice_number', i.invoice_number, 'invoice_date', i.invoice_date,
      'status', i.status, 'qr_token', i.qr_token, 'work_at', i.work_at, 'ready_at', i.ready_at,
      'delivered_at', i.delivered_at, 'net_total', i.net_total,
      'remaining', i.remaining, 'tailor_name', i.tailor_name,
      'express_percent', coalesce(i.express_percent, 0),
      'pay_state', coalesce(i.pay_state, 'none'),
      'pay_method', i.pay_method,
      'pay_reject_reason', i.pay_reject_reason,
      'pay_rejected_at', i.pay_rejected_at,
      'express_requested_at', i.express_requested_at,
      'express_confirmed_at', i.express_confirmed_at,
      'express_declined_at', i.express_declined_at,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object('service_name', it.service_name, 'quantity', it.quantity) order by it.position, it.id)
        from invoice_items it where it.invoice_id = i.id
      ), '[]'::jsonb)
    ) order by i.invoice_date desc, i.local_id desc)
    from invoices i
    where i.customer_id = cid and i.is_deleted = false and coalesce(i.is_held, false) = false
  ), '[]'::jsonb);
end $$;

-- Re-submitting payment claim clears any prior rejection reason.
create or replace function cust_pay_claim(p_token text, p_invoice uuid, p_method text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; st text;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select pay_state into st from invoices where id = p_invoice and customer_id = cid and is_deleted = false;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  if coalesce(st, 'none') = 'paid' then return jsonb_build_object('pay_state', 'paid'); end if;
  update invoices
     set pay_state = 'waiting',
         pay_method = coalesce(nullif(btrim(p_method), ''), 'instapay'),
         pay_claimed_at = now(),
         pay_reject_reason = null,
         pay_rejected_at = null
   where id = p_invoice and customer_id = cid;
  return jsonb_build_object('pay_state', 'waiting');
end $$;

-- Pending payment claims now return remaining alongside net_total.
create or replace function shop_pending_payments(p_shop uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'invoice_number', i.invoice_number, 'customer_name', c.name, 'customer_phone', c.phone,
      'net_total', i.net_total, 'remaining', coalesce(i.remaining, i.net_total),
      'pay_method', i.pay_method, 'pay_claimed_at', i.pay_claimed_at
    ) order by i.pay_claimed_at)
    from invoices i left join customers c on c.id = i.customer_id
    where i.shop_id = p_shop and i.pay_state = 'waiting' and i.is_deleted = false
  ), '[]'::jsonb);
end $$;

-- Confirming payment also zeroes remaining on the cloud row immediately.
create or replace function shop_confirm_pay(p_shop uuid, p_token text, p_invoice uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  update invoices
     set pay_state = 'paid',
         pay_confirmed_at = now(),
         pay_reject_reason = null,
         pay_rejected_at = null,
         remaining = 0
   where id = p_invoice and shop_id = p_shop;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  return jsonb_build_object('pay_state', 'paid');
end $$;

-- Rejecting payment with a mandatory reason so the customer sees why and can retry.
create or replace function shop_reject_pay(p_shop uuid, p_token text, p_invoice uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare r text;
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  r := btrim(coalesce(p_reason, ''));
  if r = '' then return jsonb_build_object('error', 'اكتب سبب الرفض'); end if;
  update invoices
     set pay_state = 'rejected',
         pay_reject_reason = r,
         pay_rejected_at = now()
   where id = p_invoice and shop_id = p_shop;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  return jsonb_build_object('pay_state', 'rejected', 'reason', r);
end $$;

revoke all on function shop_set_pay_details(uuid, text, text, text, text) from public;
grant execute on function shop_set_pay_details(uuid, text, text, text, text) to anon, authenticated;
revoke all on function shop_reject_pay(uuid, text, uuid, text) from public;
grant execute on function shop_reject_pay(uuid, text, uuid, text) to anon, authenticated;
