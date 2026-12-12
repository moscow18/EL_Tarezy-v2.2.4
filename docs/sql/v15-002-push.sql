-- Web Push subscriptions for the customer app (Dec 12, 2026).
-- One row per browser/device. The endpoint is the push service URL; p256dh and
-- auth are the keys the browser hands out when it subscribes. Only the sender
-- (server side) needs them, so the table stays closed like the rest.

create table if not exists customer_push_subs (
  endpoint    text primary key,
  customer_id uuid not null references customers(id) on delete cascade,
  p256dh      text not null,
  auth        text not null,
  created_at  timestamptz not null default now(),
  last_ok     timestamptz
);
create index if not exists push_subs_customer_idx on public.customer_push_subs (customer_id);

alter table public.customer_push_subs enable row level security;
revoke all on public.customer_push_subs from anon, authenticated;

create or replace function cust_push_subscribe(p_token text, p_endpoint text, p_p256dh text, p_auth text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if coalesce(p_endpoint, '') = '' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    return jsonb_build_object('error', 'bad_subscription');
  end if;
  insert into customer_push_subs (endpoint, customer_id, p256dh, auth)
  values (left(p_endpoint, 900), cid, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set customer_id = excluded.customer_id, p256dh = excluded.p256dh, auth = excluded.auth;
  return jsonb_build_object('ok', true);
end $$;

create or replace function cust_push_unsubscribe(p_token text, p_endpoint text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare cid uuid;
begin
  cid := session_customer(p_token);
  if cid is null then return jsonb_build_object('error', 'unauthorized'); end if;
  delete from customer_push_subs where customer_id = cid and endpoint = left(p_endpoint, 900);
  return jsonb_build_object('ok', true);
end $$;

grant execute on function cust_push_subscribe(text, text, text, text) to anon, authenticated;
grant execute on function cust_push_unsubscribe(text, text) to anon, authenticated;
