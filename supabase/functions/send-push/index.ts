// Sends a Web Push to every device the customer registered.
// Called by the notify_push trigger on customer_notifications (or by hand).
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, PUSH_SECRET (all set on the project).
import webpush from "npm:web-push@3.6.7";

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SECRET = Deno.env.get("PUSH_SECRET") ?? "";
const H = { apikey: SR, Authorization: `Bearer ${SR}` };

webpush.setVapidDetails(
  "mailto:eltarezy@example.com",
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!,
);

async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { ...H, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

Deno.serve(async (req) => {
  if (SECRET && req.headers.get("x-push-secret") !== SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body is fine */ }

  // One notification by id, or an explicit payload { customer_id, title, body, url, tag }
  let n: any = body;
  if (body.notification_id) {
    const rows = await rest(`customer_notifications?id=eq.${body.notification_id}&select=id,customer_id,title,body,invoice_id,created_at`);
    if (!rows?.length) return json({ sent: 0, reason: "notification not found" });
    n = rows[0];
    // Never push old rows that arrive late (a device syncing history, a replay).
    const ageMin = (Date.now() - new Date(n.created_at).getTime()) / 60000;
    if (ageMin > 10) return json({ sent: 0, reason: "stale", age_min: Math.round(ageMin) });
  }
  const customerId = n.customer_id;
  if (!customerId) return json({ sent: 0, reason: "no customer_id" }, 400);

  const subs = await rest(`customer_push_subs?customer_id=eq.${customerId}&select=endpoint,p256dh,auth`);
  if (!subs?.length) return json({ sent: 0, reason: "no subscriptions" });

  const payload = JSON.stringify({
    title: n.title ?? "الترزي",
    body: n.body ?? "",
    url: n.url ?? (n.invoice_id ? `./?invoice=${n.invoice_id}` : "./"),
    tag: n.tag ?? (n.id ? `n-${n.id}` : "eltarezy"),
  });

  let sent = 0, dropped = 0, failed = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, urgency: "high" });
      sent++;
    } catch (e: any) {
      const code = e?.statusCode;
      if (code === 404 || code === 410) {
        dropped++;
        await rest(`customer_push_subs?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: "DELETE" });
      } else {
        failed++;
        console.error("push failed", code, e?.body ?? e?.message);
      }
    }
  }
  return json({ sent, dropped, failed, devices: subs.length });
});

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
}
