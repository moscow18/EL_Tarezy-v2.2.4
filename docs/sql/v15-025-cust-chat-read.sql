-- v15-025: The customer's read receipt for the shop's chat messages.
--
-- This function already exists in the live project and the customer app calls it
-- when it opens the chat; it was missing from the migrations, so a project built
-- from these files would never mark a message read and the shop's chat screen
-- would sit on «اتبعتت» forever. Copied from the live definition verbatim.
--
-- Additive & idempotent. Safe to run on an existing Supabase project: it only
-- replaces the same function with the same body.

CREATE OR REPLACE FUNCTION public.cust_chat_read(p_token text, p_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare cid uuid; n int;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  update app_chat set read_at = now()
   where customer_id = cid and from_shop = true and read_at is null
     and (p_ids is null or id = any(p_ids));
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'read', n);
end;
$function$
