-- v15-022 - a craftsman's draft never reaches the customer
--
-- Applied to project tayemwnxizkldegzvprc on 2026-12-17.
--
-- A craftsman writes the order on his phone with no price; the shop prices it
-- later, and until then it is is_held = 1 / needs_pricing = 1 with a total of
-- zero. Those rows are pushed to the cloud like any other invoice, and
-- cust_orders was returning them: the customer's app listed drafts he never
-- agreed to, with an old date and no total (ART-2026-0020-412, dated 15 Dec,
-- still unpriced, was showing as a live order).
--
-- cust_orders now skips held invoices. The shop still sees them on its own
-- held list, and the moment it prices one the real invoice appears.

CREATE OR REPLACE FUNCTION public.cust_orders(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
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
    -- A craftsman's order is a draft until the shop prices it: no total, no
    -- customer agreed to it, and it can sit unpriced for days. It belongs on the
    -- shop's held list, never in the customer's app.
    where i.customer_id = cid and i.is_deleted = false and coalesce(i.is_held, false) = false
  ), '[]'::jsonb);
end $function$
