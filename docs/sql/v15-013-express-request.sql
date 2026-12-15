-- Express is a request the shop answers, not a chat message that dies.
--
-- The customer asks for his order to be rushed; the request lands in the shop's
-- screen as something to accept or refuse. Accepting sets the premium on the
-- invoice (the shop's app recalculates the total and pushes it); refusing says
-- so on the customer's side. Nothing here prices an order by itself.
--
-- Additive only. Existing invoices keep all four columns null.
alter table invoices add column if not exists express_requested_at timestamptz;
alter table invoices add column if not exists express_confirmed_at timestamptz;
alter table invoices add column if not exists express_declined_at timestamptz;
alter table invoices add column if not exists express_note text;

-- The customer asks. Only his own order, only before it is delivered, and only
-- once at a time: asking again after a refusal starts a fresh request.
create or replace function cust_express_request(p_token text, p_invoice uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; st text; dl timestamptz;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select status, delivered_at into st, dl
    from invoices where id = p_invoice and customer_id = cid and is_deleted = false;
  if not found then return jsonb_build_object('error', 'الفاتورة مش موجودة'); end if;
  if dl is not null then return jsonb_build_object('error', 'الطلب اتسلّم خلاص'); end if;
  update invoices
     set express_requested_at = now(),
         express_declined_at = null,
         express_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_invoice and customer_id = cid;
  return jsonb_build_object('express_state', 'waiting');
end $$;

-- What the shop has to answer: orders waiting for an express decision.
create or replace function shop_pending_express(p_shop uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'invoice_id', i.id, 'invoice_number', i.invoice_number,
      'customer_name', c.name, 'customer_phone', c.phone,
      'net_total', i.net_total, 'requested_at', i.express_requested_at,
      'note', i.express_note
    ) order by i.express_requested_at)
    from invoices i left join customers c on c.id = i.customer_id
    where i.shop_id = p_shop and i.is_deleted = false
      and i.express_requested_at is not null
      and i.express_confirmed_at is null
      and i.express_declined_at is null
  ), '[]'::jsonb);
end $$;

-- The shop answers. Accepting sets the premium; the shop's own app then
-- recalculates the invoice total and pushes it, so the two sides agree.
create or replace function shop_express_decide(p_shop uuid, p_token text, p_invoice uuid, p_accept boolean, p_percent numeric default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pct numeric;
begin
  if not shop_ok(p_shop, p_token) then return jsonb_build_object('error', 'unauthorized'); end if;
  if not exists (select 1 from invoices where id = p_invoice and shop_id = p_shop and is_deleted = false) then
    return jsonb_build_object('error', 'الفاتورة مش موجودة');
  end if;
  if p_accept then
    pct := greatest(0, coalesce(p_percent, 0));
    if pct > 200 then return jsonb_build_object('error', 'نسبة الإكسبريس غلط'); end if;
    update invoices
       set express_percent = pct, express_confirmed_at = now(), express_declined_at = null
     where id = p_invoice and shop_id = p_shop;
    return jsonb_build_object('express_state', 'confirmed', 'express_percent', pct);
  end if;
  update invoices
     set express_declined_at = now(), express_confirmed_at = null
   where id = p_invoice and shop_id = p_shop;
  return jsonb_build_object('express_state', 'declined');
end $$;

-- The customer's order list carries the express state, so his screen can say
-- "في انتظار موافقة المحل" or "تم تأكيد الإكسبريس" without guessing.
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
      'express_requested_at', i.express_requested_at,
      'express_confirmed_at', i.express_confirmed_at,
      'express_declined_at', i.express_declined_at,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object('service_name', it.service_name, 'quantity', it.quantity) order by it.position, it.id)
        from invoice_items it where it.invoice_id = i.id
      ), '[]'::jsonb)
    ) order by i.invoice_date desc, i.local_id desc)
    from invoices i
    where i.customer_id = cid and i.is_deleted = false
  ), '[]'::jsonb);
end $$;

revoke all on function cust_express_request(text, uuid, text) from public;
grant execute on function cust_express_request(text, uuid, text) to anon, authenticated;
revoke all on function shop_pending_express(uuid, text) from public;
grant execute on function shop_pending_express(uuid, text) to anon, authenticated;
revoke all on function shop_express_decide(uuid, text, uuid, boolean, numeric) from public;
grant execute on function shop_express_decide(uuid, text, uuid, boolean, numeric) to anon, authenticated;
