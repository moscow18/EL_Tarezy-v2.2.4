-- v15-026 — تقييم بعد التسليم: العميل يقيّم الطلب بعد ما يستلمه، تقييم واحد لكل فاتورة
-- يقدر يعدّله. الجدول مقفول (RLS من غير policies) والدخول من الدالتين بس.

create table if not exists public.customer_ratings (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  customer_id uuid not null,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  stars smallint not null check (stars between 1 and 5),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_ratings_invoice_key unique (invoice_id)
);
alter table public.customer_ratings enable row level security;
create index if not exists customer_ratings_shop_idx on public.customer_ratings (shop_id, created_at desc);
create index if not exists customer_ratings_customer_idx on public.customer_ratings (customer_id);

create or replace function public.cust_rate(p_token text, p_invoice uuid, p_stars int, p_note text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $fn$
declare cid uuid; s uuid; inv invoices;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select shop_id into s from customers where id = cid;
  select * into inv from invoices where id = p_invoice and customer_id = cid and is_deleted = false;
  if inv.id is null then return jsonb_build_object('error', 'مفيش طلب بالرقم ده'); end if;
  if inv.delivered_at is null then return jsonb_build_object('error', 'التقييم بعد التسليم بس'); end if;
  if p_stars is null or p_stars < 1 or p_stars > 5 then
    return jsonb_build_object('error', 'اختر تقييم من نجمة لخمس نجوم');
  end if;
  insert into customer_ratings (shop_id, customer_id, invoice_id, stars, note)
  values (s, cid, p_invoice, p_stars, nullif(btrim(coalesce(p_note, '')), ''))
  on conflict on constraint customer_ratings_invoice_key do update
    set stars = excluded.stars, note = excluded.note, updated_at = now()
    where customer_ratings.customer_id = cid;
  return jsonb_build_object('ok', true, 'stars', p_stars);
end $fn$;

create or replace function public.cust_my_ratings(p_token text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $fn$
declare cid uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('invoice_id', invoice_id, 'stars', stars, 'note', note)
                     order by created_at desc)
    from customer_ratings where customer_id = cid
  ), '[]'::jsonb);
end $fn$;

grant execute on function public.cust_rate(text, uuid, int, text) to anon, authenticated;
grant execute on function public.cust_my_ratings(text) to anon, authenticated;
