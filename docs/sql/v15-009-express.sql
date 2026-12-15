-- V15-009: Express flag on cloud invoices so the customer app shows EXPRESS orders.
-- Safe, additive migration: existing rows default to 0.

alter table invoices add column if not exists express_percent numeric default 0;

create or replace function cust_orders(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; s uuid; rs text[];
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select shop_id into s from customers where id = cid;
  select ready_statuses into rs from shops where shop_id = s;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'invoice_number', i.invoice_number, 'invoice_date', i.invoice_date,
      'status', i.status, 'qr_token', i.qr_token, 'work_at', i.work_at, 'ready_at', i.ready_at,
      'delivered_at', i.delivered_at, 'net_total', i.net_total,
      'remaining', i.remaining, 'tailor_name', i.tailor_name,
      'express_percent', coalesce(i.express_percent, 0),
      'items', coalesce((select jsonb_agg(jsonb_build_object('service_name', it.service_name,
                                                             'quantity', it.quantity)
                                          order by it.position)
                           from invoice_items it where it.invoice_id = i.id), '[]'::jsonb))
      order by i.invoice_date desc nulls last, i.invoice_number desc)
    from invoices i
   where i.customer_id = cid and i.is_deleted = false
     and (i.is_held = false or i.status = any (coalesce(rs, array[]::text[])))
  ), '[]'::jsonb);
end $$;
