// Password reset for the customer app: one endpoint, two actions.
//
//   { action: 'request-reset', identifier }   phone or email, as typed
//   { action: 'reset-password', token, password }
//
// The token is created and stored by cust_make_reset_token, which only the
// service role can call, and the mail is sent from here so the El-Tarezy name
// and the domain are ours. With no RESEND_API_KEY configured the token is still
// created and nothing is sent: the endpoint says so in its log rather than
// pretending, and the shop can hand the link over by hand until the domain is
// set up. Nothing here reveals whether a phone or email belongs to an account.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";

const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const FROM = Deno.env.get("RESET_FROM") ?? "الترزي <no-reply@eltarezy.com>";
const LINK_BASE = Deno.env.get("RESET_LINK_BASE") ?? "https://eltarezy-preview.vercel.app/";

const admin = createClient(SB, SR, { auth: { persistSession: false } });

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

function emailHtml(link: string) {
  return `<!doctype html><html dir="rtl" lang="ar"><body style="margin:0;background:#F2F2F7;font-family:-apple-system,'Segoe UI',Tahoma,sans-serif">
  <div style="max-width:520px;margin:0 auto;padding:32px 20px">
    <div style="font-size:22px;font-weight:700;color:#111;margin-bottom:4px">الترزي</div>
    <div style="color:#6b6b70;font-size:13px;margin-bottom:24px">متابعة طلبك من الموبايل</div>
    <div style="background:#fff;border-radius:14px;padding:22px">
      <div style="font-size:17px;font-weight:600;color:#111;margin-bottom:10px">تعيين كلمة مرور جديدة</div>
      <div style="color:#3c3c43;font-size:14px;line-height:1.8;margin-bottom:20px">
        وصلنا طلب إنك تنسى كلمة المرور. دوس على الزرار ده وهتفتح صفحة تكتب فيها كلمة المرور الجديدة.
        اللينك صالح ٣٠ دقيقة ولمرة واحدة بس. لو مش إنت اللي طلبت، اتجاهل الإيميل ده وكلمة مرورك هتفضل زي ما هي.
      </div>
      <a href="${link}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:600">تعيين كلمة المرور</a>
      <div style="color:#8e8e93;font-size:12px;margin-top:18px;word-break:break-all">${link}</div>
    </div>
    <div style="color:#8e8e93;font-size:12px;margin-top:18px">لو مش عارف تعمل إيه، كلّم المحل.</div>
  </div></body></html>`;
}

async function sendMail(to: string, link: string) {
  if (!RESEND_KEY) {
    console.log("RESEND_API_KEY is not set: reset token created, no mail sent");
    return { sent: false, reason: "email-not-configured" };
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [to],
      subject: "تعيين كلمة مرور جديدة — الترزي",
      html: emailHtml(link),
    }),
  });
  if (!r.ok) {
    const text = await r.text();
    console.error("resend failed", r.status, text);
    // Resend does not queue or retry once a quota is reached: 429 with
    // daily_quota_exceeded or monthly_quota_exceeded is a hard stop until the
    // window resets, so say that plainly instead of a generic failure.
    const quota = r.status === 429 || text.includes("quota_exceeded");
    return { sent: false, reason: quota ? "quota-exceeded" : "send-failed" };
  }
  return { sent: true };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "bad-json" }, 400); }

  if (body.action === "request-reset") {
    const identifier = String(body.identifier ?? "").trim();
    if (identifier.length < 5) return json({ ok: true });   // same answer as a miss
    const { data, error } = await admin.rpc("cust_make_reset_token", { p_identifier: identifier });
    if (error) { console.error("token", error.message); return json({ ok: true }); }
    if (!data?.token) return json({ ok: true });
    const link = `${LINK_BASE}?reset=${encodeURIComponent(data.token)}`;
    const sent = await sendMail(data.email, link);
    return json({ ok: true, ...sent });
  }

  if (body.action === "reset-password") {
    const token = String(body.token ?? "");
    const password = String(body.password ?? "");
    const { data, error } = await admin.rpc("cust_reset_password", { p_token: token, p_password: password });
    if (error) return json({ error: error.message }, 400);
    return json(data ?? { error: "unknown" });
  }

  return json({ error: "unknown-action" }, 400);
});
