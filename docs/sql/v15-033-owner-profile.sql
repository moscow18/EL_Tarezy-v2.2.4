-- v15-033 — بروفايل صاحب المحل: اسمه وتليفونه وصورته، مربوطة بحسابه هو بس.
-- دي الحاجة الوحيدة اللي التطبيق بيكتبها: صف صاحب المحل نفسه في shop_owners.
-- بيانات المحل (طلبات، عملاء، فلوس) لسه قراءة بس.
alter table shop_owners add column if not exists display_name text;
alter table shop_owners add column if not exists phone text;
alter table shop_owners add column if not exists avatar text;
alter table shop_owners add column if not exists updated_at timestamptz not null default now();

create or replace function owner_profile_save(p_name text default null, p_phone text default null, p_avatar text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null or owner_shop() is null then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;
  -- الصورة بتوصل data URL مصغّرة من الموبايل؛ السقف هنا حماية من أي حاجة أكبر.
  if p_avatar is not null and length(p_avatar) > 400000 then
    return jsonb_build_object('ok', false, 'error', 'الصورة كبيرة — جرّب صورة أصغر');
  end if;
  update shop_owners
     set display_name = nullif(btrim(coalesce(p_name, '')), ''),
         phone        = nullif(btrim(coalesce(p_phone, '')), ''),
         avatar       = case when p_avatar is null then avatar else nullif(p_avatar, '') end,
         updated_at   = now()
   where user_id = uid;
  return jsonb_build_object('ok', true, 'profile', (
    select jsonb_build_object('name', display_name, 'phone', phone, 'avatar', avatar)
      from shop_owners where user_id = uid));
end $$;
revoke all on function owner_profile_save(text, text, text) from anon;
grant execute on function owner_profile_save(text, text, text) to authenticated;

-- owner_me بقت بترجّع البروفايل كمان.
create or replace function owner_me()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare sh uuid := owner_shop(); r jsonb;
begin
  if sh is null then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  select jsonb_build_object(
    'ok', true,
    'shop', coalesce(s.name, 'الترزي'),
    'email', (select email from shop_owners where user_id = auth.uid() limit 1),
    'profile', coalesce((select jsonb_build_object('name', display_name, 'phone', phone, 'avatar', avatar)
                          from shop_owners where user_id = auth.uid() limit 1), '{}'::jsonb),
    'last_sync', greatest(
      coalesce((select max(updated_at) from invoices where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from customers where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_tailors where shop_id = sh), 'epoch'::timestamptz),
      coalesce((select max(updated_at) from shop_money where shop_id = sh), 'epoch'::timestamptz)
    )
  ) into r
  from shops s where s.shop_id = sh;
  return coalesce(r, jsonb_build_object('ok', false, 'error', 'not found'));
end $$;
revoke all on function owner_me() from anon;
grant execute on function owner_me() to authenticated;
