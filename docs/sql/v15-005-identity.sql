-- Identity: one customer, one row, whatever way the number is written.
--
-- norm_phone keeps every digit. That is right for storing what was typed, but it
-- is the wrong key for matching: "+20 100 123 4567" stores as 201001234567 and
-- "01001234567" stores as 01001234567, so the same person would get two rows and
-- the app account would sit on the one without the orders. norm_phone_eg folds
-- every accepted way of writing an Egyptian mobile into 01XXXXXXXXX, and the
-- customer-facing functions match on it. Nothing stored is rewritten: the match
-- is computed from customers.phone, so old rows keep their original text.
create or replace function norm_phone_eg(p text) returns text
language sql immutable as $$
  with d as (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as raw)
  select nullif(
    case
      when raw like '0020%' and length(raw) >= 13 then '0' || substr(raw, 5)
      when raw like '20%'   and length(raw) = 12   then '0' || substr(raw, 3)
      when length(raw) = 10 and left(raw, 1) = '1' then '0' || raw
      else raw
    end, '')
  from d
$$;

create or replace function cust_signup(p_shop uuid, p_name text, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; existing uuid;
begin
  pn := norm_phone(p_phone);
  if pn is null or length(pn) < 8 then
    return jsonb_build_object('error', 'رقم الموبايل غير صحيح');
  end if;
  if length(coalesce(p_password,'')) < 6 then
    return jsonb_build_object('error', 'كلمة المرور قصيرة');
  end if;
  -- The same number written two ways must not open two accounts.
  if exists (select 1 from customer_credentials where norm_phone_eg(phone) = norm_phone_eg(p_phone)) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل');
  end if;

  -- Link to the shop's existing customer row when the phone matches, whichever
  -- way it was written: the stored text is canonicalised before comparing, so
  -- "+201001234567" in the shop finds the app's "01001234567" and vice versa.
  select id into existing from customers
   where shop_id = p_shop and is_deleted = false
     and (norm_phone_eg(phone) = norm_phone_eg(p_phone) or phone_norm = pn)
   order by (phone_norm = pn) desc, local_id nulls last
   limit 1;

  if existing is not null then
    cid := existing;
    update customers set name = coalesce(nullif(p_name,''), name), updated_at = now() where id = cid;
  else
    insert into customers (shop_id, name, phone, phone_norm)
    values (p_shop, nullif(p_name,''), p_phone, pn) returning id into cid;
  end if;

  -- One account per customer: signing up again with the same number, in any
  -- written form, must not leave a second password on the same record.
  if exists (select 1 from customer_credentials where customer_id = cid) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل');
  end if;

  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, p_phone, coalesce(norm_phone_eg(p_phone), pn), crypt(p_password, gen_salt('bf', 10)));

  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;

create or replace function cust_login(p_shop uuid, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; h text;
begin
  pn := norm_phone(p_phone);
  select cc.customer_id, cc.pass_hash into cid, h
    from customer_credentials cc join customers c on c.id = cc.customer_id
   where (cc.phone_norm = pn or norm_phone_eg(cc.phone) = norm_phone_eg(p_phone))
     and c.shop_id = p_shop and c.is_deleted = false
   order by (cc.phone_norm = pn) desc
   limit 1;
  if cid is null or not bcrypt_ok(p_password, h) then
    return jsonb_build_object('error', 'بيانات الدخول غير صحيحة');
  end if;
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;

create or replace function shop_push(p_shop uuid, p_token text, p_batch jsonb, p_seq bigint default 0)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare item jsonb; applied int := 0; r jsonb; ex_id uuid; inv_id uuid; remap jsonb := '[]'::jsonb;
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
        is_held, needs_pricing, points_earned, points_redeemed, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'invoice_number',
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        r->>'tailor_name', (r->>'invoice_date')::date,
        r->>'status', r->>'qr_token', (r->>'work_at')::timestamptz, (r->>'ready_at')::timestamptz, (r->>'delivered_at')::timestamptz,
        coalesce((r->>'net_total')::numeric,0), coalesce((r->>'amount_paid')::numeric,0),
        coalesce((r->>'remaining')::numeric,0), coalesce((r->>'is_held')::boolean,false),
        coalesce((r->>'needs_pricing')::boolean,false), coalesce((r->>'points_earned')::int,0),
        coalesce((r->>'points_redeemed')::int,0), coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
        invoice_number = excluded.invoice_number, customer_id = excluded.customer_id,
        tailor_name = excluded.tailor_name, invoice_date = excluded.invoice_date,
        status = excluded.status, qr_token = excluded.qr_token, work_at = excluded.work_at, ready_at = excluded.ready_at, delivered_at = excluded.delivered_at,
        net_total = excluded.net_total, amount_paid = excluded.amount_paid,
        remaining = excluded.remaining, is_held = excluded.is_held,
        needs_pricing = excluded.needs_pricing, points_earned = excluded.points_earned,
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
      insert into app_chat (id, shop_id, customer_id, from_shop, body, client_id, created_at)
      values ((r->>'id')::uuid, p_shop,
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        coalesce((r->>'from_shop')::boolean,true), r->>'body', r->>'client_id',
        coalesce((r->>'created_at')::timestamptz, now()))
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
end $$;

-- One account per customer, enforced in the table as well as in the function.
create unique index if not exists customer_credentials_customer_idx on customer_credentials (customer_id);
