-- v15-027 — صفحة المحل: العنوان والمواعيد والواتساب واللوكيشن، ومتوسط تقييم العملاء
-- إضافة أعمدة بس؛ مفيش حذف ومفيش تغيير على أي عمود قديم.

alter table public.shops add column if not exists address text;
alter table public.shops add column if not exists hours text;
alter table public.shops add column if not exists whatsapp text;
alter table public.shops add column if not exists lat double precision;
alter table public.shops add column if not exists lng double precision;

create or replace function public.cust_shop(p_token text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $fn$
declare cid uuid; s uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  select shop_id into s from customers where id = cid;
  return coalesce((
    select jsonb_build_object(
      'name', sh.name,
      'phone', sh.phone,
      'address', sh.address,
      'hours', sh.hours,
      'whatsapp', sh.whatsapp,
      'lat', sh.lat,
      'lng', sh.lng,
      'rating_avg', (select round(avg(stars)::numeric, 1) from customer_ratings r where r.shop_id = s),
      'rating_count', (select count(*) from customer_ratings r where r.shop_id = s))
    from shops sh where sh.shop_id = s
  ), '{}'::jsonb);
end $fn$;

grant execute on function public.cust_shop(text) to anon, authenticated;
