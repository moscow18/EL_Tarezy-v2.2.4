-- v15-021 — invoices reach the customer, and the phone is the link
--
-- Applied to project tayemwnxizkldegzvprc on 2026-12-17.
--
-- 1. shop_push, customers branch: when the shop pushes a customer who already
--    signed up in the app, that row was adopted and then flagged
--    claim_unverified = true unless customers.phone_verified was set. Nothing
--    ever set phone_verified, so every adopted account stayed flagged, and
--    cust_orders answers [] for a flagged account. The invoices were in the
--    cloud, attached to the right customer, and the app showed nothing at all.
--    The flag is now cleared on adoption instead: the phone is the link.
--
-- 2. cust_me now returns pending_link (the same claim_unverified flag) so the
--    app can show its "this number is already the shop customer" card, and
--    cust_link_receipt exists for that card to call. Before this the app checked
--    me.pending_link, which was never sent, and called cust_link_receipt, which
--    did not exist: a flagged account had no way back to its own orders.
--
-- 3. shop_pull now includes the customer behind every chat in the same pull, so
--    a message from a number the shop has not pulled yet is linked to that
--    customer instead of being dropped by the shop sync.
--
-- Backfill applied with this file:
--   update customers set claim_unverified = false where claim_unverified;
--
-- No table and no column was dropped.

CREATE OR REPLACE FUNCTION public.shop_push(p_shop uuid, p_token text, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$ 
declare item jsonb; applied int := 0; r jsonb; ex_id uuid; inv_id uuid; remap jsonb := '[]'::jsonb; adopted boolean := false;
begin
  if not shop_ok(p_shop, p_token) then
    return jsonb_build_object('error', 'unauthorized');
  end if;
  -- Rows written by the shop are logged as 'shop' so the shop does not pull
  -- its own writes back.
  perform set_config('app.sync_source', 'shop', true);

  for item in select * from jsonb_array_elements(p_batch) loop
    r := item->'row';
    case item->>'table'

    when 'customers' then
      -- A restored backup or a fresh copy of the same shop data arrives with new
      -- uuids but the same local_id. Adopt the id the cloud already knows and tell
      -- the client, instead of failing on the (shop_id, local_id) unique key.
      ex_id := null;
      if (r->>'local_id') is not null then
        select id into ex_id from customers where shop_id = p_shop and local_id = (r->>'local_id')::int;
      end if;
      -- The customer signed up in the app before this shop ever pushed them, so
      -- the cloud made a row with no local_id. Claim that row instead of making a
      -- second one, or the app account would sit on a record with no orders.
      if ex_id is null and (r->>'local_id') is not null then
        select id into ex_id from customers
         where shop_id = p_shop and local_id is null and is_deleted = false
           and norm_phone_eg(phone) = norm_phone_eg(r->>'phone')
         order by updated_at asc
         limit 1;
        if ex_id is not null then adopted := true; end if;
      end if;
      if ex_id is null then ex_id := (r->>'id')::uuid;
      elsif ex_id <> (r->>'id')::uuid then
        remap := remap || jsonb_build_object('table', 'customers', 'local_id', (r->>'local_id')::int, 'id', ex_id);
      end if;
      insert into customers (id, shop_id, local_id, name, phone, phone_norm, points_balance, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'name', r->>'phone',
              norm_phone(r->>'phone'), coalesce((r->>'points_balance')::int,0),
              coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
        -- The adopted row keeps the local_id it was just given, so the next push
        -- finds it by local_id instead of matching the phone again.
        local_id = coalesce(excluded.local_id, customers.local_id),
        name = excluded.name, phone = excluded.phone, phone_norm = excluded.phone_norm,
        points_balance = excluded.points_balance, is_deleted = excluded.is_deleted, updated_at = now();
      -- The phone is the link. When the app account and the shop's row are the
      -- same person, the invoice has to show on that phone the moment it is
      -- pushed. Flagging the account here hid every order it ever had, with no
      -- way back: the app has no code step for a row the shop itself created.
      if adopted then
        update customers set claim_unverified = false where id = ex_id;
      end if;
      adopted := false;

    when 'invoices' then
      ex_id := null;
      if (r->>'local_id') is not null then
        select id into ex_id from invoices where shop_id = p_shop and local_id = (r->>'local_id')::int;
      end if;
      if ex_id is null then ex_id := (r->>'id')::uuid;
      elsif ex_id <> (r->>'id')::uuid then
        remap := remap || jsonb_build_object('table', 'invoices', 'local_id', (r->>'local_id')::int, 'id', ex_id);
      end if;
      insert into invoices (id, shop_id, local_id, invoice_number, customer_id, tailor_name,
        invoice_date, status, qr_token, work_at, ready_at, delivered_at, net_total, amount_paid, remaining,
        is_held, needs_pricing, points_earned, points_redeemed, express_percent, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'invoice_number',
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        r->>'tailor_name', (r->>'invoice_date')::date,
        r->>'status', r->>'qr_token', (r->>'work_at')::timestamptz, (r->>'ready_at')::timestamptz, (r->>'delivered_at')::timestamptz,
        coalesce((r->>'net_total')::numeric,0), coalesce((r->>'amount_paid')::numeric,0),
        coalesce((r->>'remaining')::numeric,0), coalesce((r->>'is_held')::boolean,false),
        coalesce((r->>'needs_pricing')::boolean,false), coalesce((r->>'points_earned')::int,0),
        coalesce((r->>'points_redeemed')::int,0), coalesce((r->>'express_percent')::numeric,0),
        coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
        invoice_number = excluded.invoice_number, customer_id = excluded.customer_id,
        tailor_name = excluded.tailor_name, invoice_date = excluded.invoice_date,
        status = excluded.status, qr_token = excluded.qr_token, work_at = excluded.work_at, ready_at = excluded.ready_at, delivered_at = excluded.delivered_at,
        net_total = excluded.net_total, amount_paid = excluded.amount_paid,
        remaining = excluded.remaining, is_held = excluded.is_held,
        needs_pricing = excluded.needs_pricing, points_earned = excluded.points_earned, express_percent = excluded.express_percent,
        points_redeemed = excluded.points_redeemed, is_deleted = excluded.is_deleted,
        updated_at = now();

    when 'invoice_items' then
      -- position is the local item id, so one row per item per invoice: a re-copied
      -- database replaces the item instead of adding a second copy of it.
      delete from invoice_items
       where shop_id = p_shop
         and invoice_id = coalesce(
               (select i.id from invoices i where i.shop_id = p_shop and i.local_id = nullif(r->>'invoice_local_id','')::int),
               (r->>'invoice_id')::uuid)
         and position = coalesce((r->>'position')::int,0)
         and id <> (r->>'id')::uuid;
      insert into invoice_items (id, shop_id, invoice_id, service_name, quantity, position)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select i.id from invoices i where i.shop_id = p_shop and i.local_id = nullif(r->>'invoice_local_id','')::int),
          (r->>'invoice_id')::uuid),
        r->>'service_name',
        coalesce((r->>'quantity')::int,1), coalesce((r->>'position')::int,0))
      on conflict (id) do update set
        service_name = excluded.service_name, quantity = excluded.quantity,
        position = excluded.position;

    when 'customer_notifications' then
      -- The invoice may already be in the cloud under an id the client has not
      -- adopted yet (restored backup, fresh copy of the same shop data), so the
      -- local invoice id wins over the uuid the client invented for it.
      inv_id := nullif(r->>'invoice_id','')::uuid;
      if nullif(r->>'invoice_local_id','') is not null then
        select i.id into ex_id from invoices i
         where i.shop_id = p_shop and i.local_id = (r->>'invoice_local_id')::int;
        if ex_id is not null then inv_id := ex_id; end if;
      end if;
      -- One notification per invoice and title: a re-run or a restored backup
      -- replaces it instead of stacking a second identical one in the app.
      delete from customer_notifications
       where shop_id = p_shop
         and title = r->>'title'
         and invoice_id is not distinct from inv_id
         and id <> (r->>'id')::uuid;
      insert into customer_notifications (id, shop_id, customer_id, invoice_id, title, body, created_at)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        inv_id,
        r->>'title', r->>'body', coalesce((r->>'created_at')::timestamptz, now()))
      on conflict (id) do update set title = excluded.title, body = excluded.body,
        invoice_id = excluded.invoice_id;

    when 'app_chat' then
      insert into app_chat (id, shop_id, customer_id, from_shop, body, client_id, created_at, kind, media_path, media_mime, media_dur)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        coalesce((r->>'from_shop')::boolean,true), r->>'body', r->>'client_id',
        coalesce((r->>'created_at')::timestamptz, now()),
        coalesce(nullif(r->>'kind',''),'text'), nullif(r->>'media_path',''),
        nullif(r->>'media_mime',''), nullif(r->>'media_dur','')::int)
      on conflict do nothing;

    when 'loyalty_ledger' then
      insert into loyalty_ledger (id, shop_id, customer_id, invoice_id, kind, points, note, created_at)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        nullif(r->>'invoice_id','')::uuid,
        r->>'kind', (r->>'points')::int, r->>'note',
        coalesce((r->>'created_at')::timestamptz, now()))
      on conflict (id) do nothing;

    when 'loyalty_settings' then
      insert into loyalty_settings (shop_id, enabled, egp_per_point)
      values (p_shop, coalesce((r->>'enabled')::boolean,true), coalesce((r->>'egp_per_point')::numeric,10))
      on conflict (shop_id) do update set enabled = excluded.enabled,
                                          egp_per_point = excluded.egp_per_point;

    when 'loyalty_tiers' then
      insert into loyalty_tiers (shop_id, points_required, discount_percent)
      values (p_shop, (r->>'points_required')::int, (r->>'discount_percent')::numeric)
      on conflict (shop_id, points_required) do update set discount_percent = excluded.discount_percent;

    else
      return jsonb_build_object('error', 'unknown table ' || coalesce(item->>'table',''));
    end case;

    applied := applied + 1;
  end loop;

  insert into shop_sync (shop_id, last_push_seq, last_seen_at)
  values (p_shop, p_seq, now())
  on conflict (shop_id) do update set last_seen_at = now(),
    last_push_seq = greatest(coalesce(shop_sync.last_push_seq, 0), p_seq);

  perform set_config('app.sync_source', '', true);
  return jsonb_build_object('applied', applied, 'remap', remap);
end  $function$

CREATE OR REPLACE FUNCTION public.shop_pull(p_shop uuid, p_token text, p_cursor bigint DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare cur bigint; out jsonb;
begin
  if not shop_ok(p_shop, p_token) then
    return jsonb_build_object('error', 'unauthorized');
  end if;

  select coalesce(max(seq), p_cursor) into cur from change_log where shop_id = p_shop;

  with changed as (
    select table_name, row_id from change_log
     where shop_id = p_shop and seq > p_cursor and seq <= cur and source = 'client'
     group by table_name, row_id
  )
  select jsonb_build_object(
    'cursor', cur,
    -- Every customer whose row changed, plus the customer behind every chat in
    -- this pull: the shop applies customers before chats, so a message from a
    -- number it has not seen yet is linked instead of being dropped.
    'customers', coalesce((select jsonb_agg(to_jsonb(c)) from customers c
                           where c.id in (
                             select c2.id from customers c2
                               join changed ch on ch.row_id = c2.id and ch.table_name = 'customers'
                             union
                             select a2.customer_id from app_chat a2
                               join changed ch2 on ch2.row_id = a2.id and ch2.table_name = 'app_chat'
                           )), '[]'::jsonb),
    'app_chat', coalesce((select jsonb_agg(to_jsonb(a)) from app_chat a
                            join changed ch on ch.row_id = a.id and ch.table_name = 'app_chat'
                           where a.from_shop = false), '[]'::jsonb),
    -- The shop's own messages come back only as read marks: the customer opened
    -- them. Nothing about the shop reading the customer's messages travels the
    -- other way, because nothing records it.
    'chat_reads', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'read_at', a.read_at))
                            from app_chat a
                            join changed ch on ch.row_id = a.id and ch.table_name = 'app_chat'
                           where a.from_shop = true and a.read_at is not null), '[]'::jsonb),
    'customer_notifications', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'read', n.read))
                            from customer_notifications n
                            join changed ch on ch.row_id = n.id and ch.table_name = 'customer_notifications'), '[]'::jsonb)
  ) into out;

  insert into shop_sync (shop_id, last_pull_cursor, last_seen_at)
  values (p_shop, cur, now())
  on conflict (shop_id) do update set last_seen_at = now(),
    last_pull_cursor = greatest(coalesce(shop_sync.last_pull_cursor,0), cur);

  return out;
end;
$function$

CREATE OR REPLACE FUNCTION public.cust_me(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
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
                            'pending_link', coalesce(claim_unverified, false),
                            'loyalty_use_count', uses,
                            'ladder', case when pct is null then null else jsonb_build_object(
                              'current_percent', pct, 'next_percent', nxt,
                              'rung', (uses % array_length(tiers,1)) + 1, 'of', array_length(tiers,1)) end,
                            'shop', coalesce((
                              select jsonb_build_object('instapay_ipa', instapay_ipa, 'wallet_number', wallet_number)
                              from shops where shop_id = s), '{}'::jsonb))
    into r from customers where id = cid;
  return r;
end $function$

CREATE OR REPLACE FUNCTION public.cust_link_receipt(p_token text, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare cid uuid; s uuid; pn text; iid uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error','unauthorized'); end if;
  select shop_id, phone_norm into s, pn from customers where id = cid;
  select i.id into iid from invoices i left join customers c on c.id = i.customer_id
   where i.shop_id = s and i.is_deleted = false
     and (lower(coalesce(i.qr_token,'')) = lower(trim(coalesce(p_code,'')))
          or lower(coalesce(i.invoice_number,'')) = lower(trim(coalesce(p_code,'')))
          or (pn is not null and c.phone_norm = pn))
   order by i.invoice_date desc nulls last, i.local_id desc nulls last
   limit 1;
  if iid is null then return jsonb_build_object('error','مفيش فاتورة بالكود ده'); end if;
  update customers set claim_unverified = false, phone_verified = true where id = cid;
  return jsonb_build_object('ok', true);
end $function$

