-- Express payment step, in the customer app.
--
-- The customer sees the amount with the express premium already in it and the
-- shop's own collection address (from company_settings, mirrored to shops), taps
-- دفعت, and the order sits in "في انتظار تأكيد الدفع" until the shop confirms it
-- with "تم استلام الدفع". Nothing here decides that money arrived: the shop does.
--
-- Additive only. Existing invoices default to 'none'.
alter table invoices add column if not exists express_percent numeric default 0;
alter table invoices add column if not exists pay_state text default 'none';
alter table invoices add column if not exists pay_method text;
alter table invoices add column if not exists pay_claimed_at timestamptz;
alter table invoices add column if not exists pay_confirmed_at timestamptz;

-- The customer's own order list now carries what the payment step needs.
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
      'items', coalesce((
        select jsonb_agg(jsonb_build_object('service_name', it.service_name, 'quantity', it.quantity) order by it.position, it.id)
        from invoice_items it where it.invoice_id = i.id
      ), '[]'::jsonb)
    ) order by i.invoice_date desc, i.local_id desc)
    from invoices i
    where i.customer_id = cid and i.is_deleted = false
  ), '[]'::jsonb);
end $$;

-- The customer says "I paid". This records the claim; it never marks it paid.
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
         pay_method = coalesce(nullif(p_method, ''), 'instapay'),
         pay_claimed_at = now()
   where id = p_invoice and customer_id = cid;
  return jsonb_build_object('pay_state', 'waiting');
end $$;

-- The shop confirms the money arrived. Only the shop can say that.
create or replace function shop_confirm_pay(p_shop uuid, p_token text, p_invoice uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  update invoices set pay_state = 'paid', pay_confirmed_at = now()
   where id = p_invoice and shop_id = p_shop;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  return jsonb_build_object('pay_state', 'paid');
end $$;

revoke all on function cust_pay_claim(text, uuid, text) from public;
grant execute on function cust_pay_claim(text, uuid, text) to anon, authenticated;
revoke all on function shop_confirm_pay(uuid, text, uuid) from public;
grant execute on function shop_confirm_pay(uuid, text, uuid) to anon, authenticated;
