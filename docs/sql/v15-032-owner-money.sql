-- v15-032 — فلوس المحل في السحابة، لصاحب المحل بس.
-- كل الحركات المالية بتتخزن في جدول واحد (shop_money) بأنواع، والورديات في
-- shop_shifts. القراءة بدالة واحدة owner_money() مربوطة بحساب صاحب المحل
-- (shop_owners)؛ مفيش أي قراءة مباشرة للجداول ولا للـ anon.

alter table customers add column if not exists balance numeric(12,2) default 0;

create table if not exists shop_money (
  id            uuid primary key default gen_random_uuid(),
  shop_id       uuid not null references shops(shop_id) on delete cascade,
  kind          text not null,              -- treasury | expense | advance | salary | return
  local_id      integer not null,
  day           date,
  at            text,
  label         text,
  sub           text,
  employee      text,
  amount        numeric(12,2) not null default 0,
  direction     text,                       -- إيراد / مصروف
  treasury_type text,
  balance_after numeric(12,2),
  is_deleted    boolean not null default false,
  updated_at    timestamptz not null default now(),
  unique (shop_id, kind, local_id)
);
alter table shop_money enable row level security;
create index if not exists shop_money_day_idx on shop_money (shop_id, day, kind);

create table if not exists shop_shifts (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references shops(shop_id) on delete cascade,
  local_id     integer not null,
  employee     text,
  started_at   timestamptz,
  opening_cash numeric(12,2) default 0,
  status       text,
  total_sales  numeric(12,2) default 0,
  total_expenses numeric(12,2) default 0,
  invoice_count integer default 0,
  is_deleted   boolean not null default false,
  updated_at   timestamptz not null default now(),
  unique (shop_id, local_id)
);
alter table shop_shifts enable row level security;

create or replace function owner_money(p_date date default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); d date; r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  d := coalesce(p_date, (now() at time zone 'Africa/Cairo')::date);
  with m as (
    select * from shop_money where shop_id = sh and not is_deleted and day = d
  ), per_type as (
    select treasury_type,
           coalesce(sum(case when direction = 'إيراد' then amount else 0 end), 0) as in_sum,
           coalesce(sum(case when direction <> 'إيراد' then amount else 0 end), 0) as out_sum
      from m where kind = 'treasury' group by treasury_type
  ), bal as (
    select distinct on (treasury_type) treasury_type, balance_after
      from shop_money
     where shop_id = sh and kind = 'treasury' and balance_after is not null and not is_deleted
     order by treasury_type, day desc nulls last, at desc nulls last, updated_at desc
  )
  select jsonb_build_object(
    'ok', true,
    'date', d,
    'last_sync', greatest(
      coalesce((select max(updated_at) from shop_money where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from invoices where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_shifts where shop_id = sh), 'epoch'::timestamptz)
    ),
    'drawer', jsonb_build_object(
      'in', coalesce((select in_sum from per_type where treasury_type = 'الخزينة'), 0),
      'out', coalesce((select out_sum from per_type where treasury_type = 'الخزينة'), 0),
      'net', coalesce((select in_sum - out_sum from per_type where treasury_type = 'الخزينة'), 0),
      'balance', coalesce((select balance_after from bal where treasury_type = 'الخزينة'), 0)
    ),
    'vodafone', jsonb_build_object(
      'in', coalesce((select in_sum from per_type where treasury_type = 'فودافون كاش'), 0),
      'out', coalesce((select out_sum from per_type where treasury_type = 'فودافون كاش'), 0),
      'net', coalesce((select in_sum - out_sum from per_type where treasury_type = 'فودافون كاش'), 0),
      'balance', coalesce((select balance_after from bal where treasury_type = 'فودافون كاش'), 0)
    ),
    'instapay', jsonb_build_object(
      'in', coalesce((select in_sum from per_type where treasury_type = 'إنستا باي'), 0),
      'out', coalesce((select out_sum from per_type where treasury_type = 'إنستا باي'), 0),
      'net', coalesce((select in_sum - out_sum from per_type where treasury_type = 'إنستا باي'), 0),
      'balance', coalesce((select balance_after from bal where treasury_type = 'إنستا باي'), 0)
    ),
    'expenses', jsonb_build_object(
      'total', coalesce((select sum(amount) from m where kind = 'expense'), 0),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('type_name', label, 'description', sub, 'amount', amount, 'employee_name', employee, 'time', at) order by at desc nulls last)
                          from m where kind = 'expense'), '[]'::jsonb)
    ),
    'advances', jsonb_build_object(
      'total', coalesce((select sum(amount) from m where kind = 'advance'), 0),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('employee_name', employee, 'amount', amount, 'notes', label) order by at desc nulls last)
                          from m where kind = 'advance'), '[]'::jsonb)
    ),
    'returns', coalesce((select jsonb_agg(jsonb_build_object('invoice_number', x.label, 'notes', x.sub,
                            'total_returned', x.amount, 'customer_name', x.cname) order by x.at desc nulls last)
                          from (select mm.*, (select cu.name from invoices i join customers cu on cu.id = i.customer_id
                                               where i.shop_id = sh and i.invoice_number = mm.label limit 1) as cname
                                  from m mm where mm.kind = 'return') x), '[]'::jsonb),
    'movements', coalesce((select jsonb_agg(jsonb_build_object('type', direction, 'description', label, 'amount', amount, 'treasury_type', treasury_type, 'time', at) order by at desc nulls last)
                          from m where kind = 'treasury'), '[]'::jsonb),
    'salariesMonth', coalesce((select sum(amount) from shop_money
                                where shop_id = sh and kind = 'salary' and not is_deleted
                                  and date_trunc('month', day) = date_trunc('month', d)), 0),
    'unpaid', jsonb_build_object(
      'total', coalesce((select sum(remaining) from invoices where shop_id = sh and not is_deleted and coalesce(remaining,0) > 0), 0),
      'invoices', coalesce((select count(*) from invoices where shop_id = sh and not is_deleted and coalesce(remaining,0) > 0), 0)
    ),
    'shift', coalesce((
      select jsonb_build_object('open', coalesce(status,'مفتوح') = 'مفتوح', 'employee', employee,
                                'start', started_at, 'openingCash', opening_cash,
                                'sales', total_sales, 'expenses', total_expenses, 'invoices', invoice_count)
        from shop_shifts where shop_id = sh and not is_deleted order by started_at desc nulls last limit 1
    ), jsonb_build_object('open', false))
  ) into r;
  return coalesce(r, jsonb_build_object('ok', false, 'error', 'not found'));
end $$;

revoke all on function owner_money(date) from anon;
grant execute on function owner_money(date) to authenticated;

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
      insert into customers (id, shop_id, local_id, name, phone, phone_norm, points_balance, balance, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'name', r->>'phone',
              norm_phone(r->>'phone'), coalesce((r->>'points_balance')::int,0),
              coalesce((r->>'balance')::numeric,0),
              coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
        -- The adopted row keeps the local_id it was just given, so the next push
        -- finds it by local_id instead of matching the phone again.
        local_id = coalesce(excluded.local_id, customers.local_id),
        name = excluded.name, phone = excluded.phone, phone_norm = excluded.phone_norm,
        points_balance = excluded.points_balance, balance = excluded.balance,
        is_deleted = excluded.is_deleted, updated_at = now();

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
        is_held, needs_pricing, points_earned, points_redeemed, is_deleted, updated_at,
        pickup_at, created_at, is_returned, tailor_local_id)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'invoice_number',
        coalesce(
          (select c.id from customers c where c.shop_id = p_shop and c.local_id = nullif(r->>'customer_local_id','')::int),
          nullif(r->>'customer_id','')::uuid),
        r->>'tailor_name', (r->>'invoice_date')::date,
        r->>'status', r->>'qr_token', (r->>'work_at')::timestamptz, (r->>'ready_at')::timestamptz, (r->>'delivered_at')::timestamptz,
        coalesce((r->>'net_total')::numeric,0), coalesce((r->>'amount_paid')::numeric,0),
        coalesce((r->>'remaining')::numeric,0), coalesce((r->>'is_held')::boolean,false),
        coalesce((r->>'needs_pricing')::boolean,false), coalesce((r->>'points_earned')::int,0),
        coalesce((r->>'points_redeemed')::int,0), coalesce((r->>'is_deleted')::boolean,false), now(),
        (r->>'pickup_at')::timestamptz, (r->>'created_at')::timestamptz,
        coalesce((r->>'is_returned')::boolean,false), nullif(r->>'tailor_local_id','')::int)
      on conflict (id) do update set
        invoice_number = excluded.invoice_number, customer_id = excluded.customer_id,
        tailor_name = excluded.tailor_name, invoice_date = excluded.invoice_date,
        status = excluded.status, qr_token = excluded.qr_token, work_at = excluded.work_at, ready_at = excluded.ready_at, delivered_at = excluded.delivered_at,
        net_total = excluded.net_total, amount_paid = excluded.amount_paid,
        remaining = excluded.remaining, is_held = excluded.is_held,
        needs_pricing = excluded.needs_pricing, points_earned = excluded.points_earned,
        points_redeemed = excluded.points_redeemed, is_deleted = excluded.is_deleted,
        pickup_at = excluded.pickup_at, created_at = excluded.created_at,
        is_returned = excluded.is_returned, tailor_local_id = excluded.tailor_local_id,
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

    when 'shop_tailors' then
      -- قائمة الصنايعية الخفيفة: الاسم والنشاط بس. مفيش تليفون ولا مرتب هنا.
      ex_id := null;
      if (r->>'local_id') is not null then
        select id into ex_id from shop_tailors where shop_id = p_shop and local_id = (r->>'local_id')::int;
      end if;
      if ex_id is null then ex_id := coalesce(nullif(r->>'id','')::uuid, gen_random_uuid()); end if;
      insert into shop_tailors (id, shop_id, local_id, name, is_active, has_app, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'name',
              coalesce((r->>'is_active')::boolean,true), coalesce((r->>'has_app')::boolean,false),
              coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set local_id = excluded.local_id, name = excluded.name,
        is_active = excluded.is_active, has_app = excluded.has_app,
        is_deleted = excluded.is_deleted, updated_at = now();

    when 'shop_money' then
      insert into shop_money (id, shop_id, kind, local_id, day, at, label, sub, employee, amount, direction, treasury_type, balance_after, is_deleted, updated_at)
      values (coalesce(nullif(r->>'id','')::uuid, gen_random_uuid()), p_shop, r->>'kind', (r->>'local_id')::int,
              nullif(r->>'day','')::date, r->>'at', r->>'label', r->>'sub', r->>'employee',
              coalesce((r->>'amount')::numeric, 0), r->>'direction', r->>'treasury_type',
              nullif(r->>'balance_after','')::numeric, coalesce((r->>'is_deleted')::boolean, false), now())
      on conflict (shop_id, kind, local_id) do update set
        day = excluded.day, at = excluded.at, label = excluded.label, sub = excluded.sub,
        employee = excluded.employee, amount = excluded.amount, direction = excluded.direction,
        treasury_type = excluded.treasury_type, balance_after = excluded.balance_after,
        is_deleted = excluded.is_deleted, updated_at = now();

    when 'shop_shifts' then
      insert into shop_shifts (id, shop_id, local_id, employee, started_at, opening_cash, status, total_sales, total_expenses, invoice_count, is_deleted, updated_at)
      values (coalesce(nullif(r->>'id','')::uuid, gen_random_uuid()), p_shop, (r->>'local_id')::int,
              r->>'employee', (r->>'started_at')::timestamptz, coalesce((r->>'opening_cash')::numeric,0),
              r->>'status', coalesce((r->>'total_sales')::numeric,0), coalesce((r->>'total_expenses')::numeric,0),
              coalesce((r->>'invoice_count')::int,0), coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (shop_id, local_id) do update set
        employee = excluded.employee, started_at = excluded.started_at, opening_cash = excluded.opening_cash,
        status = excluded.status, total_sales = excluded.total_sales, total_expenses = excluded.total_expenses,
        invoice_count = excluded.invoice_count, is_deleted = excluded.is_deleted, updated_at = now();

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

-- أرصدة العملاء (الآجل) بقت بتتزامن، فقائمة العملاء بتوري رصيد كل عميل والإجمالي،
-- وصفحة العميل بتوري فواتيره.
create or replace function owner_customers(p_q text default '')
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  with base as (
    select c.id, c.name, c.phone, c.points_balance, coalesce(c.balance,0) as balance,
           (select count(*) from invoices i where i.customer_id = c.id and not i.is_deleted) as orders,
           (select max(i.invoice_date) from invoices i where i.customer_id = c.id and not i.is_deleted) as last_order
      from customers c
     where c.shop_id = sh and not c.is_deleted
       and (coalesce(p_q,'') = '' or coalesce(c.name,'') ilike '%'||p_q||'%'
            or coalesce(c.phone_norm,'') like '%'||regexp_replace(p_q, '[^0-9]', '', 'g')||'%')
  )
  select jsonb_build_object(
    'ok', true, 'count', count(*), 'balance', coalesce(sum(balance),0),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'name', name, 'phone', phone, 'points', coalesce(points_balance,0),
      'balance', balance, 'orders', orders, 'last_order', last_order
    ) order by balance desc, points_balance desc nulls last), '[]'::jsonb)
  ) into r
  from base;
  return coalesce(r, jsonb_build_object('ok', true, 'count', 0, 'balance', 0, 'rows', '[]'::jsonb));
end $$;
revoke all on function owner_customers(text) from anon;
grant execute on function owner_customers(text) to authenticated;

create or replace function owner_customer(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); c record; r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  select * into c from customers where id = p_id and shop_id = sh and not is_deleted;
  if not found then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
  select jsonb_build_object(
    'ok', true,
    'customer', jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone,
      'current_balance', coalesce(c.balance,0), 'points_balance', coalesce(c.points_balance,0)),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', local_id, 'invoice_number', invoice_number, 'invoice_date', invoice_date,
        'status', status, 'net_total', net_total, 'remaining', remaining,
        'tailor_name', tailor_name, 'is_returned', is_returned) order by invoice_date desc nulls last)
      from (select * from invoices where shop_id = sh and customer_id = p_id and not is_deleted
             order by invoice_date desc nulls last limit 20) x), '[]'::jsonb)
  ) into r;
  return r;
end $$;
revoke all on function owner_customer(uuid) from anon;
grant execute on function owner_customer(uuid) to authenticated;

-- الرئيسية: لمحة فلوس مع الطلبات (درج/فودافون/إنستا باي/مصروفات/سلف/آجل).
create or replace function owner_home()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb; d date := (now() at time zone 'Africa/Cairo')::date;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  with live as (
    select * from invoices
     where shop_id = sh and not is_deleted and not coalesce(is_held, false)
       and status not in ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')
  ), m as (
    select * from shop_money where shop_id = sh and not is_deleted and day = d
  ), per_type as (
    select treasury_type,
           coalesce(sum(case when direction = 'إيراد' then amount else 0 end), 0) as in_sum,
           coalesce(sum(case when direction <> 'إيراد' then amount else 0 end), 0) as out_sum
      from m where kind = 'treasury' group by treasury_type
  ), bal as (
    select distinct on (treasury_type) treasury_type, balance_after
      from shop_money
     where shop_id = sh and kind = 'treasury' and balance_after is not null and not is_deleted
     order by treasury_type, day desc nulls last, at desc nulls last, updated_at desc
  )
  select jsonb_build_object(
    'ok', true,
    'shop', (select name from shops where shop_id = sh),
    'last_sync', greatest(
      coalesce((select max(updated_at) from invoices where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from customers where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_tailors where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_money where shop_id = sh), 'epoch'::timestamptz)
    ),
    'orders', jsonb_build_object(
      'received', count(*) filter (where status = 'استلام الطلب'),
      'working',  count(*) filter (where status not in ('استلام الطلب','في انتظار الاستلام','جاهز للاستلام')),
      'waiting',  count(*) filter (where status in ('في انتظار الاستلام','جاهز للاستلام')),
      'express',  count(*) filter (where coalesce(express_percent,0) > 0),
      'overdue',  count(*) filter (where pickup_at is not null and pickup_at < now()),
      'active',   count(*)
    ),
    'deliveredToday', (select count(*) from invoices
                        where shop_id = sh and not is_deleted and status = 'تم التسليم'
                          and (delivered_at at time zone 'Africa/Cairo')::date = d),
    'pendingPricing', (select count(*) from invoices
                        where shop_id = sh and not is_deleted and coalesce(needs_pricing,false) and coalesce(is_held,false)),
    'tailorsWorking', (select count(distinct coalesce(tailor_local_id, -1)) from live where tailor_name is not null),
    'customers', jsonb_build_object('total', (select count(*) from customers where shop_id = sh and not is_deleted)),
    'treasury', jsonb_build_object(
      'drawer', jsonb_build_object(
        'today', coalesce((select in_sum - out_sum from per_type where treasury_type = 'الخزينة'), 0),
        'balance', coalesce((select balance_after from bal where treasury_type = 'الخزينة'), 0)),
      'vodafone', jsonb_build_object(
        'today', coalesce((select in_sum - out_sum from per_type where treasury_type = 'فودافون كاش'), 0),
        'balance', coalesce((select balance_after from bal where treasury_type = 'فودافون كاش'), 0)),
      'instapay', jsonb_build_object(
        'today', coalesce((select in_sum - out_sum from per_type where treasury_type = 'إنستا باي'), 0),
        'balance', coalesce((select balance_after from bal where treasury_type = 'إنستا باي'), 0))
    ),
    'expenses', coalesce((select sum(amount) from m where kind = 'expense'), 0),
    'advances', coalesce((select sum(amount) from m where kind = 'advance'), 0),
    'unpaid', coalesce((select sum(remaining) from invoices where shop_id = sh and not is_deleted and coalesce(remaining,0) > 0), 0),
    'shift', coalesce((
      select jsonb_build_object('open', coalesce(status,'مفتوح') = 'مفتوح', 'employee', employee,
                                'start', started_at, 'openingCash', opening_cash,
                                'sales', total_sales, 'expenses', total_expenses, 'invoices', invoice_count)
        from shop_shifts where shop_id = sh and not is_deleted order by started_at desc nulls last limit 1
    ), jsonb_build_object('open', false))
  ) into r
  from live;
  return coalesce(r, jsonb_build_object('ok', false, 'error', 'not found'));
end $$;
revoke all on function owner_home() from anon;
grant execute on function owner_home() to authenticated;
