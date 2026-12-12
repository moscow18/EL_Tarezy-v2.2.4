-- Sends a Web Push whenever a notification row reaches the cloud, which is how
-- the customer hears about an order stage, a chat message or a change in
-- points with the app closed. The row itself is written by the shop and synced
-- up; this only turns it into a push.
--
-- Setup, once per project:
--   1. set the function secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, PUSH_SECRET
--      (the private key never goes into this repo, only into the project)
--   2. store the same PUSH_SECRET in vault so the trigger can send it:
--        select vault.create_secret('<PUSH_SECRET value>', 'push_secret', 'shared secret for send-push');
--   3. run this file.
create extension if not exists pg_net;

create or replace function public.customer_push_notify() returns trigger
language plpgsql security definer set search_path = public, net, vault as $fn$
declare s text;
begin
  -- A device syncing its history replays old rows; those must never buzz a phone.
  if new.created_at < now() - interval '10 minutes' then
    return new;
  end if;
  select decrypted_secret into s from vault.decrypted_secrets where name = 'push_secret' limit 1;
  perform net.http_post(
    url := 'https://tayemwnxizkldegzvprc.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', coalesce(s, '')),
    body := jsonb_build_object('notification_id', new.id),
    timeout_milliseconds := 5000);
  return new;
exception when others then
  -- A push must never break the sync that carries the real data.
  return new;
end
$fn$;

drop trigger if exists customer_push_notify_t on public.customer_notifications;
create trigger customer_push_notify_t after insert on public.customer_notifications
for each row execute function public.customer_push_notify();
