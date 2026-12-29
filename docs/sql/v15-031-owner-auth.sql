-- v15-031 — دخول صاحب المحل بحساب Supabase Auth (إيميل وباسورد)
-- مفيش توكن ومفيش QR: الحساب نفسه هو المفتاح، وبيتقري المحل من جدول الربط.
-- الفلوس لسه بره السحابة زي ما هي.

create table if not exists shop_owners (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  shop_id    uuid not null references shops(shop_id) on delete cascade,
  email      text,
  created_at timestamptz not null default now()
);
alter table shop_owners enable row level security;
-- مفيش أي policy: الجدول مقفول تماماً. الوصول بس من الدوال definer.

create or replace function owner_shop() returns uuid
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select shop_id from shop_owners where user_id = auth.uid() limit 1
$$;

-- ── الدوال الأربعة: المحل من الحساب، مش من العميل ──────────────────────────
create or replace function owner_me()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  select jsonb_build_object(
    'ok', true,
    'shop', coalesce(s.name, 'الترزي'),
    'last_sync', greatest(
      coalesce((select max(updated_at) from invoices where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from customers where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_tailors where shop_id = sh), 'epoch'::timestamptz)
    )
  ) into r
  from shops s where s.shop_id = sh;
  return coalesce(r, jsonb_build_object('ok', false, 'error', 'not found'));
end $$;

create or replace function owner_home()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  with live as (
    select * from invoices
     where shop_id = sh and not is_deleted and not coalesce(is_held, false)
       and status not in ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')
  )
  select jsonb_build_object(
    'ok', true,
    'shop', (select name from shops where shop_id = sh),
    'last_sync', greatest(
      coalesce((select max(updated_at) from invoices where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from customers where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_tailors where shop_id = sh), 'epoch'::timestamptz)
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
                          and (delivered_at at time zone 'Africa/Cairo')::date = (now() at time zone 'Africa/Cairo')::date),
    'pendingPricing', (select count(*) from invoices
                        where shop_id = sh and not is_deleted and coalesce(needs_pricing,false) and coalesce(is_held,false)),
    'tailorsWorking', (select count(distinct coalesce(tailor_local_id, -1)) from live where tailor_name is not null),
    'customers', jsonb_build_object('total', (select count(*) from customers where shop_id = sh and not is_deleted))
  ) into r
  from live;
  return coalesce(r, jsonb_build_object('ok', false, 'error', 'not found'));
end $$;

create or replace function owner_orders(p_status text default 'active', p_tailor integer default null, p_q text default '')
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  with base as (
    select i.*, c.name as customer_name, c.phone as customer_phone
      from invoices i left join customers c on c.id = i.customer_id
     where i.shop_id = sh and not i.is_deleted and not coalesce(i.is_held, false)
  ), picked as (
    select * from base
     where case coalesce(p_status, 'active')
             when 'received' then status = 'استلام الطلب'
             when 'working'  then status not in ('استلام الطلب','في انتظار الاستلام','جاهز للاستلام','تم التسليم','مستلم','مرتجع','ملغي','ملغى')
             when 'waiting'  then status in ('في انتظار الاستلام','جاهز للاستلام')
             when 'express'  then coalesce(express_percent,0) > 0
             when 'overdue'  then pickup_at is not null and pickup_at < now()
             when 'done'     then status = 'تم التسليم'
             when 'all'      then true
             else status not in ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')
           end
       and (p_tailor is null or tailor_local_id = p_tailor)
       and (coalesce(p_q,'') = '' or invoice_number ilike '%'||p_q||'%'
            or coalesce(customer_name,'') ilike '%'||p_q||'%'
            or coalesce(customer_phone,'') ilike '%'||p_q||'%')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', local_id, 'invoice_number', invoice_number, 'status', status,
      'invoice_date', invoice_date, 'pickup_at', pickup_at, 'created_at', created_at,
      'work_started_at', work_at, 'ready_at', ready_at, 'delivered_at', delivered_at,
      'express_percent', coalesce(express_percent,0), 'net_total', coalesce(net_total,0),
      'remaining', coalesce(remaining,0), 'needs_pricing', coalesce(needs_pricing,false),
      'is_overdue', (pickup_at is not null and pickup_at < now()),
      'tailor_local_id', tailor_local_id, 'tailor_name', tailor_name,
      'customer_name', customer_name, 'customer_phone', customer_phone,
      'items', coalesce((select jsonb_agg(jsonb_build_object('service_name', it.service_name, 'quantity', it.quantity)
                                 order by it.position)
                          from invoice_items it where it.invoice_id = picked.id), '[]'::jsonb)
    ) order by (coalesce(express_percent,0) > 0) desc, pickup_at asc nulls last, id desc), '[]'::jsonb) into r
  from picked;
  return coalesce(r, '[]'::jsonb);
end $$;

create or replace function owner_tailors()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  with ids as (
    select local_id as tid, name as tname, is_active, has_app from shop_tailors
     where shop_id = sh and not is_deleted and local_id is not null
    union
    select distinct tailor_local_id, tailor_name, true, false from invoices
     where shop_id = sh and not is_deleted and tailor_local_id is not null
       and tailor_local_id not in (select local_id from shop_tailors where shop_id = sh and local_id is not null)
  ), agg as (
    select tailor_local_id as tid,
      count(*) filter (where status not in ('تم التسليم','مستلم','مرتجع','ملغي','ملغى','في انتظار الاستلام','جاهز للاستلام') and not coalesce(is_held,false)) as active,
      count(*) filter (where status in ('في انتظار الاستلام','جاهز للاستلام') and not coalesce(is_held,false)) as waiting,
      count(*) filter (where status = 'تم التسليم' and (delivered_at at time zone 'Africa/Cairo')::date = (now() at time zone 'Africa/Cairo')::date) as done_today,
      count(*) filter (where coalesce(express_percent,0) > 0 and status not in ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')) as express,
      count(*) filter (where pickup_at is not null and pickup_at < now()
                          and status not in ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')) as overdue,
      count(*) filter (where invoice_date >= date_trunc('month', now() at time zone 'Africa/Cairo')::date) as month_count,
      coalesce(sum(net_total) filter (where invoice_date >= date_trunc('month', now() at time zone 'Africa/Cairo')::date), 0) as month_value,
      round(avg(extract(epoch from (ready_at - work_at))/3600)::numeric, 1) as avg_hours,
      max(greatest(coalesce(delivered_at, 'epoch'::timestamptz), coalesce(ready_at, 'epoch'::timestamptz), coalesce(work_at, 'epoch'::timestamptz))) as last_at
    from invoices where shop_id = sh and not is_deleted group by tailor_local_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', ids.tid, 'name', coalesce(nullif(ids.tname,''), 'بدون اسم'),
      'is_active', coalesce(ids.is_active,true), 'has_app', coalesce(ids.has_app,false),
      'active', coalesce(agg.active,0), 'waiting', coalesce(agg.waiting,0),
      'done_today', coalesce(agg.done_today,0), 'express', coalesce(agg.express,0),
      'overdue', coalesce(agg.overdue,0), 'month_count', coalesce(agg.month_count,0),
      'month_value', coalesce(agg.month_value,0), 'avg_hours', agg.avg_hours,
      'last_at', nullif(agg.last_at, 'epoch'::timestamptz)
    ) order by coalesce(nullif(ids.tname,''), 'بدون اسم')), '[]'::jsonb) into r
  from ids left join agg on agg.tid = ids.tid;
  return coalesce(r, '[]'::jsonb);
end $$;

create or replace function owner_customers(p_q text default '')
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  with base as (
    select c.id, c.name, c.phone, c.points_balance,
           (select count(*) from invoices i where i.customer_id = c.id and not i.is_deleted) as orders,
           (select max(i.invoice_date) from invoices i where i.customer_id = c.id and not i.is_deleted) as last_order
      from customers c
     where c.shop_id = sh and not c.is_deleted
       and (coalesce(p_q,'') = '' or coalesce(c.name,'') ilike '%'||p_q||'%'
            or coalesce(c.phone_norm,'') like '%'||regexp_replace(p_q, '[^0-9]', '', 'g')||'%')
  )
  select jsonb_build_object(
    'ok', true, 'count', count(*),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'name', name, 'phone', phone, 'points', coalesce(points_balance,0),
      'orders', orders, 'last_order', last_order
    ) order by points_balance desc nulls last), '[]'::jsonb)
  ) into r
  from base;
  return coalesce(r, jsonb_build_object('ok', true, 'count', 0, 'rows', '[]'::jsonb));
end $$;

-- ── الصلاحيات: الحساب المسجل بس ───────────────────────────────────────────
revoke all on function owner_me() from anon;
revoke all on function owner_home() from anon;
revoke all on function owner_orders(text, integer, text) from anon;
revoke all on function owner_tailors() from anon;
revoke all on function owner_customers(text) from anon;
grant execute on function owner_me() to authenticated;
grant execute on function owner_home() to authenticated;
grant execute on function owner_orders(text, integer, text) to authenticated;
grant execute on function owner_tailors() to authenticated;
grant execute on function owner_customers(text) to authenticated;

-- ── مسح مسار التوكن القديم ────────────────────────────────────────────────
drop function if exists owner_me(uuid, text);
drop function if exists owner_home(uuid, text);
drop function if exists owner_orders(uuid, text, text, integer, text);
drop function if exists owner_tailors(uuid, text);
drop function if exists owner_customers(uuid, text, text);
drop function if exists owner_ok(uuid, text);
drop function if exists shop_owner_token_set(uuid, text, text);
drop function if exists shop_owner_token_clear(uuid, text);
alter table shops drop column if exists owner_token_hash;
alter table shops drop column if exists owner_token_set_at;
