-- v15-028: shop_pull بيرجّع الفواتير كمان، مش العملاء بس.
--
-- ليه: جهاز المحل الجديد لازم يشوف فواتير المحل مش بس العملاء والأرصدة.
-- الـpull كان بيرجّع اللي جاي من الأبليكيشن (source='client')؛ الفواتير اللي
-- بتتكتب على جهاز بتيجي source='shop'، فمكانش فيه طريقة توصل لجهاز تاني.
--
-- الأمان: التنزيل إضافة بس. العميل (cloud-sync + database/invoice-pull.js) بيدخل
-- الفاتورة لو مش موجودة، ومبيكتبش فوق فاتورة موجودة — الداتابيز المحلية تفضل
-- المصدر. والتنزيل مرتين مش بيكرر: المطابقة بـcloud_id وبعدها برقم الفاتورة.
--
-- لسه ماتطبقش على المشروع. التطبيق بكلمة صاحب المحل.

create or replace function public.shop_pull(p_shop uuid, p_token text, p_cursor bigint default 0)
returns jsonb
language plpgsql
security definer
as $function$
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
  ),
  -- اللي اتكتب على جهاز المحل نفسه (source='shop'): الفواتير وبنودها بس،
  -- عشان جهاز تاني يقدر يشوفها. العملاء ليهم مسارهم فوق.
  changed_shop as (
    select table_name, row_id from change_log
     where shop_id = p_shop and seq > p_cursor and seq <= cur and source = 'shop'
       and table_name in ('invoices', 'invoice_items')
     group by table_name, row_id
  ),
  inv as (
    select row_id as id from changed where table_name = 'invoices'
    union
    select row_id as id from changed_shop where table_name = 'invoices'
  ),
  items as (
    select row_id as id from changed where table_name = 'invoice_items'
    union
    select row_id as id from changed_shop where table_name = 'invoice_items'
    union
    select it.id from invoice_items it join inv on it.invoice_id = inv.id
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
                             union
                             -- عميل كل فاتورة نازلة، وإلا الفاتورة توصل من غير صاحبها
                             select i3.customer_id from invoices i3
                               join inv on inv.id = i3.id
                              where i3.customer_id is not null
                           )), '[]'::jsonb),
    -- فواتير المحل: اللي اتكتبت على أي جهاز. العميل بيدخل اللي مش موجود عنده بس.
    'invoices', coalesce((select jsonb_agg(to_jsonb(i) order by i.invoice_date, i.local_id)
                            from invoices i
                            join inv on inv.id = i.id
                           where coalesce(i.is_deleted, false) = false), '[]'::jsonb),
    'invoice_items', coalesce((select jsonb_agg(to_jsonb(it) order by it.position)
                                 from invoice_items it
                                 join items on items.id = it.id), '[]'::jsonb),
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
$function$;

revoke all on function public.shop_pull(uuid, text, bigint) from public;
grant execute on function public.shop_pull(uuid, text, bigint) to anon;
