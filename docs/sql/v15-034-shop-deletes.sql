-- v15-034 — المسح من المحل بيوصل للسحابة.
-- المحل بيمسح عميل أو فاتورة نهائي (زي «العملاء الوهميين»)، والسحابة كانت
-- بتفضل محتفظة بالصف. الدالة دي بتعلّم الصف ممسوح عند صاحب المحل بس.
create or replace function shop_delete_rows(p_shop uuid, p_token text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare item jsonb; applied int := 0;
begin
  if not shop_ok(p_shop, p_token) then
    return jsonb_build_object('error', 'unauthorized');
  end if;
  for item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    if (item->>'id') is null then continue; end if;
    if item->>'table' = 'customers' then
      update customers set is_deleted = true, updated_at = now()
       where id = (item->>'id')::uuid and shop_id = p_shop;
      applied := applied + 1;
    elsif item->>'table' = 'invoices' then
      update invoices set is_deleted = true, updated_at = now()
       where id = (item->>'id')::uuid and shop_id = p_shop;
      applied := applied + 1;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'applied', applied);
end $$;
revoke all on function shop_delete_rows(uuid, text, jsonb) from anon;
grant execute on function shop_delete_rows(uuid, text, jsonb) to anon;
