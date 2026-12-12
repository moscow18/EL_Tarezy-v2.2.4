-- ============================================================================
-- V15 cloud schema — Stage 1
-- Run once, in the Supabase dashboard: SQL Editor > New query > paste > Run.
--
-- Access model: every table has RLS on with no policies, so nothing is
-- readable or writable through the public API with the anon key. All reads and
-- writes go through the functions at the bottom of this file, which check
-- either a customer session token or the shop's sync token.
-- The shop PC never holds a service_role key.
-- ============================================================================

-- Everything below runs with a pinned search path. Supabase installs extensions
-- in the "extensions" schema, and the editor's session path is not guaranteed to
-- include it, so crypt()/digest()/gen_salt() resolve only if we say so here.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

set search_path to public, extensions, pg_temp;

-- ── Tables ──────────────────────────────────────────────────────────────────

create table if not exists shops (
  shop_id         uuid primary key,
  name            text not null,
  phone           text,
  logo_url        text,
  app_slug        text unique,
  ready_statuses  text[] not null default array['جاهز للاستلام','في انتظار الاستلام'],
  sync_token_hash text not null,
  created_at      timestamptz not null default now()
);

create table if not exists customers (
  id             uuid primary key default gen_random_uuid(),
  shop_id        uuid not null references shops(shop_id) on delete cascade,
  local_id       integer,
  name           text,
  phone          text,
  phone_norm     text,
  points_balance integer not null default 0,
  is_deleted     boolean not null default false,
  updated_at     timestamptz not null default now(),
  unique (shop_id, local_id)
);
create index if not exists customers_phone_idx on public.customers (shop_id, phone_norm);

create table if not exists invoices (
  id             uuid primary key,
  shop_id        uuid not null references shops(shop_id) on delete cascade,
  local_id       integer,
  invoice_number text,
  customer_id    uuid references customers(id) on delete cascade,
  tailor_name    text,
  invoice_date   date,
  status         text,
  qr_token       text,
  work_at        timestamptz,
  ready_at       timestamptz,
  delivered_at   timestamptz,
  net_total      numeric(12,2) default 0,
  amount_paid    numeric(12,2) default 0,
  remaining      numeric(12,2) default 0,
  is_held        boolean default false,
  needs_pricing  boolean default false,
  points_earned  integer default 0,
  points_redeemed integer default 0,
  updated_at     timestamptz not null default now(),
  is_deleted     boolean not null default false,
  unique (shop_id, local_id)
);
create index if not exists invoices_customer_idx on public.invoices (customer_id, updated_at desc);

-- Item names and quantities only. Line prices stay off the cloud (product
-- decision: the customer app shows the invoice total).
create table if not exists invoice_items (
  id           uuid primary key,
  shop_id      uuid not null references shops(shop_id) on delete cascade,
  invoice_id   uuid not null references invoices(id) on delete cascade,
  service_name text,
  quantity     integer default 1,
  position     integer default 0
);
create index if not exists invoice_items_invoice_idx on public.invoice_items (invoice_id);

-- Password hashes only. No client can read this table.
create table if not exists customer_credentials (
  customer_id uuid primary key references customers(id) on delete cascade,
  phone       text not null,
  phone_norm  text not null,
  pass_hash   text not null,
  created_at  timestamptz not null default now()
);
create unique index if not exists customer_credentials_phone_idx on customer_credentials (phone_norm);

-- Session tokens are stored hashed; the raw token never lands in the database.
create table if not exists customer_sessions (
  token_hash  text primary key,
  customer_id uuid not null references customers(id) on delete cascade,
  created_at  timestamptz not null default now(),
  last_seen   timestamptz,
  expires_at  timestamptz not null
);

create table if not exists customer_notifications (
  id          uuid primary key,
  shop_id     uuid not null references shops(shop_id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  invoice_id  uuid,
  title       text,
  body        text,
  read        boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists notifications_customer_idx on public.customer_notifications (customer_id, created_at desc);

create table if not exists app_chat (
  id          uuid primary key,
  shop_id     uuid not null references shops(shop_id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  from_shop   boolean not null default false,
  body        text not null,
  client_id   text unique,
  created_at  timestamptz not null default now()
);
create index if not exists app_chat_customer_idx on public.app_chat (customer_id, created_at);

create table if not exists loyalty_settings (
  shop_id      uuid primary key references shops(shop_id) on delete cascade,
  enabled      boolean not null default true,
  egp_per_point numeric not null default 10
);

create table if not exists loyalty_tiers (
  shop_id          uuid not null references shops(shop_id) on delete cascade,
  points_required  integer not null,
  discount_percent numeric not null,
  primary key (shop_id, points_required)
);

create table if not exists loyalty_ledger (
  id          uuid primary key,
  shop_id     uuid not null references shops(shop_id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  invoice_id  uuid,
  kind        text not null,
  points      integer not null,
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists loyalty_ledger_customer_idx on public.loyalty_ledger (customer_id, created_at desc);

create table if not exists shop_sync (
  shop_id          uuid primary key references shops(shop_id) on delete cascade,
  last_push_seq    bigint,
  last_pull_cursor bigint,
  last_seen_at     timestamptz,
  app_version      text
);

-- Pull cursor. Written by triggers, read by shop_pull.
create table if not exists change_log (
  seq        bigserial primary key,
  shop_id    uuid not null,
  table_name text not null,
  row_id     uuid not null,
  op         text not null,
  source     text not null default 'client',
  at         timestamptz not null default now()
);
create index if not exists change_log_shop_idx on public.change_log (shop_id, seq);

-- ── Change log triggers ─────────────────────────────────────────────────────

create or replace function log_change() returns trigger
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  insert into change_log (shop_id, table_name, row_id, op, source)
  values (coalesce(new.shop_id, old.shop_id), tg_table_name, coalesce(new.id, old.id),
          lower(tg_op), coalesce(nullif(current_setting('app.sync_source', true), ''), 'client'));
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['customers','invoices','invoice_items','customer_notifications',
                           'app_chat','loyalty_ledger']
  loop
    execute format('drop trigger if exists trg_log_change on public.%I', t);
    execute format('create trigger trg_log_change after insert or update or delete on public.%I
                    for each row execute function public.log_change()', t);
  end loop;
end $$;

-- ── Lock the tables down ────────────────────────────────────────────────────
-- No policies means no row is visible to anon or authenticated. Only the
-- security-definer functions below can reach the data.

do $$
declare t text;
begin
  foreach t in array array['shops','customers','invoices','invoice_items','customer_credentials',
                           'customer_sessions','customer_notifications','app_chat',
                           'loyalty_settings','loyalty_tiers','loyalty_ledger','shop_sync','change_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
do $$
declare r record;
begin
  for r in select c.relname
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'S'
              and (c.relname like 'change_log%' or c.relname like 'shops%'
                   or c.relname like 'customers%' or c.relname like 'invoices%'
                   or c.relname like 'app_chat%' or c.relname like 'loyalty_%'
                   or c.relname like 'customer_%')
  loop
    execute format('revoke all on sequence public.%I from anon, authenticated', r.relname);
  end loop;
end $$;

-- ── Helpers ─────────────────────────────────────────────────────────────────

create or replace function norm_phone(p text) returns text
language sql immutable as $$
  select nullif(regexp_replace(coalesce(p,''), '[^0-9]', '', 'g'), '')
$$;

-- bcryptjs writes $2a$ or $2b$; pgcrypto expects the $2a$ prefix.
create or replace function bcrypt_ok(p_password text, p_hash text) returns boolean
language sql immutable as $$
  select p_hash is not null
     and p_password is not null
     and crypt(p_password, replace(replace(p_hash, '$2b$', '$2a$'), '$2y$', '$2a$'))
         = replace(replace(p_hash, '$2b$', '$2a$'), '$2y$', '$2a$')
$$;

create or replace function session_customer(p_token text) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid;
begin
  if p_token is null or length(p_token) < 20 then return null; end if;
  select customer_id into cid from customer_sessions
   where token_hash = encode(digest(p_token, 'sha256'), 'hex')
     and expires_at > now();
  if cid is not null then
    update customer_sessions set last_seen = now()
     where token_hash = encode(digest(p_token, 'sha256'), 'hex');
  end if;
  return cid;
end $$;

create or replace function shop_ok(p_shop uuid, p_token text) returns boolean
language sql security definer set search_path = public, extensions, pg_temp as $$
  select exists (select 1 from shops
                  where shop_id = p_shop
                    and sync_token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex'))
$$;

create or replace function new_session(p_customer uuid) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare t text;
begin
  t := encode(gen_random_bytes(32), 'hex');
  insert into customer_sessions (token_hash, customer_id, expires_at)
  values (encode(digest(t, 'sha256'), 'hex'), p_customer, now() + interval '30 days');
  return t;
end $$;

-- ── Customer: signup / login / me ───────────────────────────────────────────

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
  if exists (select 1 from customer_credentials where phone_norm = pn) then
    return jsonb_build_object('error', 'الرقم مسجل بالفعل');
  end if;

  -- Link to the shop's existing customer row when the phone matches.
  select id into existing from customers
   where shop_id = p_shop and phone_norm = pn and is_deleted = false limit 1;

  if existing is not null then
    cid := existing;
    update customers set name = coalesce(nullif(p_name,''), name), updated_at = now() where id = cid;
  else
    insert into customers (shop_id, name, phone, phone_norm)
    values (p_shop, nullif(p_name,''), p_phone, pn) returning id into cid;
  end if;

  insert into customer_credentials (customer_id, phone, phone_norm, pass_hash)
  values (cid, p_phone, pn, crypt(p_password, gen_salt('bf', 10)));

  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;

create or replace function cust_login(p_shop uuid, p_phone text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare pn text; cid uuid; h text;
begin
  pn := norm_phone(p_phone);
  select cc.customer_id, cc.pass_hash into cid, h
    from customer_credentials cc join customers c on c.id = cc.customer_id
   where cc.phone_norm = pn and c.shop_id = p_shop and c.is_deleted = false;
  if cid is null or not bcrypt_ok(p_password, h) then
    return jsonb_build_object('error', 'بيانات الدخول غير صحيحة');
  end if;
  return jsonb_build_object('token', new_session(cid), 'customer_id', cid);
end $$;

create or replace function cust_me(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; r jsonb;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select jsonb_build_object('id', id, 'name', name, 'phone', phone, 'points_balance', points_balance)
    into r from customers where id = cid;
  return r;
end $$;

-- ── Customer: orders, notifications, chat, points ───────────────────────────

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

create or replace function cust_notifications(p_token text, p_mark_read boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; r jsonb;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'body', body,
                                               'read', read, 'created_at', created_at)
                            order by created_at desc), '[]'::jsonb)
    into r from customer_notifications where customer_id = cid;
  if p_mark_read then
    update customer_notifications set read = true where customer_id = cid and read = false;
  end if;
  return r;
end $$;

create or replace function cust_chat_list(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', id, 'from_shop', from_shop, 'body', body,
                                        'created_at', created_at, 'client_id', client_id)
                     order by created_at)
      from (select * from app_chat where customer_id = cid order by created_at desc limit 100) x
  ), '[]'::jsonb);
end $$;

create or replace function cust_chat_send(p_token text, p_body text, p_client_id text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; s uuid; new_id uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if coalesce(trim(p_body),'') = '' then return jsonb_build_object('error', 'empty'); end if;
  select shop_id into s from customers where id = cid;

  insert into app_chat (id, shop_id, customer_id, from_shop, body, client_id)
  values (gen_random_uuid(), s, cid, false, left(p_body, 2000), p_client_id)
  on conflict (client_id) do nothing
  returning id into new_id;

  return jsonb_build_object('ok', true, 'id', coalesce(new_id, (
    select id from app_chat where client_id = p_client_id)));
end $$;

create or replace function cust_points(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid; s uuid; bal integer; r jsonb;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select shop_id, points_balance into s, bal from customers where id = cid;
  select jsonb_build_object(
    'balance', coalesce(bal, 0),
    'level', case when coalesce(bal,0) >= 1000 then 'عميل ذهبي' when coalesce(bal,0) >= 500 then 'عميل مميز' else null end,
    'settings', coalesce((select jsonb_build_object('enabled', enabled, 'egp_per_point', egp_per_point,
                                                     'expiry_months', expiry_months, 'max_discount_percent', max_discount_percent)
                            from loyalty_settings where shop_id = s), '{}'::jsonb),
    'tiers', coalesce((select jsonb_agg(jsonb_build_object('points_required', points_required,
                                                           'discount_percent', discount_percent)
                                        order by points_required)
                         from loyalty_tiers where shop_id = s), '[]'::jsonb),
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'points', points,
                                                            'note', note, 'created_at', created_at)
                                         order by created_at desc)
                          from (select * from loyalty_ledger where customer_id = cid
                                 order by created_at desc limit 50) l), '[]'::jsonb)
  ) into r;
  return r;
end $$;

-- ── Shop side: push and pull ────────────────────────────────────────────────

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
      if ex_id is null then ex_id := (r->>'id')::uuid;
      elsif ex_id <> (r->>'id')::uuid then
        remap := remap || jsonb_build_object('table', 'customers', 'local_id', (r->>'local_id')::int, 'id', ex_id);
      end if;
      insert into customers (id, shop_id, local_id, name, phone, phone_norm, points_balance, is_deleted, updated_at)
      values (ex_id, p_shop, (r->>'local_id')::int, r->>'name', r->>'phone',
              norm_phone(r->>'phone'), coalesce((r->>'points_balance')::int,0),
              coalesce((r->>'is_deleted')::boolean,false), now())
      on conflict (id) do update set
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

-- Pull returns the changed rows the shop does not own: new signups, customer
-- chat, notification read flags. Shop-owned rows are never pulled back.
create or replace function shop_pull(p_shop uuid, p_token text, p_cursor bigint default 0)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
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
    'customers', coalesce((select jsonb_agg(to_jsonb(c)) from customers c
                            join changed ch on ch.row_id = c.id and ch.table_name = 'customers'), '[]'::jsonb),
    'app_chat', coalesce((select jsonb_agg(to_jsonb(a)) from app_chat a
                            join changed ch on ch.row_id = a.id and ch.table_name = 'app_chat'
                           where a.from_shop = false), '[]'::jsonb),
    'customer_notifications', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'read', n.read))
                            from customer_notifications n
                            join changed ch on ch.row_id = n.id and ch.table_name = 'customer_notifications'), '[]'::jsonb)
  ) into out;

  insert into shop_sync (shop_id, last_pull_cursor, last_seen_at)
  values (p_shop, cur, now())
  on conflict (shop_id) do update set last_seen_at = now(),
    last_pull_cursor = greatest(coalesce(shop_sync.last_pull_cursor,0), cur);

  return out;
end $$;

-- ── Grants: only the functions are reachable with the anon key ─────────────

revoke all on function public.log_change() from public;
revoke all on function public.session_customer(text) from public;
revoke all on function public.shop_ok(uuid, text) from public;
revoke all on function public.new_session(uuid) from public;
revoke all on function public.shop_push(uuid, text, jsonb, bigint) from public;
revoke all on function public.shop_pull(uuid, text, bigint) from public;

grant execute on function public.cust_signup(uuid, text, text, text) to anon, authenticated;
grant execute on function public.cust_login(uuid, text, text) to anon, authenticated;
grant execute on function public.cust_me(text) to anon, authenticated;
grant execute on function public.cust_orders(text) to anon, authenticated;
grant execute on function public.cust_notifications(text, boolean) to anon, authenticated;
grant execute on function public.cust_chat_list(text) to anon, authenticated;
grant execute on function public.cust_chat_send(text, text, text) to anon, authenticated;
grant execute on function public.cust_points(text) to anon, authenticated;
grant execute on function public.shop_push(uuid, text, jsonb, bigint) to anon;
grant execute on function public.shop_pull(uuid, text, bigint) to anon;

-- ============================================================================
-- After this file runs, the shop row is created from the agent side with the
-- service_role key (shop_id, name, app_slug, sync_token_hash). Nothing else is
-- seeded by hand; Stage 2 pushes the real data.
-- ============================================================================
