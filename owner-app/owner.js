/* ── تطبيق صاحب المحل — EL-TARZY ─────────────────────────────────────────
   تطبيق منفصل بيقرا بيانات المحل من جهاز المحل نفسه (نفس قاعدة البيانات)،
   مربوط بكود من الإعدادات على موبايل واحد. قراءة فقط: مفيش أي كتابة في
   السيستم من هنا. كل طلب بيتبعت بتوكن صاحب المحل + معرّف الموبايل. */
const $ = (s) => document.querySelector(s);
const app = $('#app');

// التطبيق سحابي بالكامل؛ لو على الموبايل بقايا توكن من النسخة القديمة بتتشال.
let T = '';
try { localStorage.removeItem('otoken'); localStorage.removeItem('oapi'); } catch (e) {}
const DEV_ID = (() => {
  try {
    let d = localStorage.getItem('odevice');
    if (!d) { d = 'odev_' + (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2, 12))); localStorage.setItem('odevice', d); }
    return d;
  } catch (e) { return 'odev_fallback'; }
})();
const DEV_LABEL = (() => {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  return 'موبايل صاحب المحل';
})();

// لو الصفحة نفسها جاية من سيرفر المحل، الأساس هو نفس العنوان؛ غير كده بنسأل.
let API = (() => {
  const saved = (() => { try { return localStorage.getItem('oapi') || ''; } catch (e) { return ''; } })();
  if (saved) return saved.replace(/\/+$/, '');
  // على فيرسيل مفيش سيرفر محل: الأساسي هو السحابة.
  if (/\/owner\.html$/.test(location.pathname) && location.protocol.startsWith('http')) return location.origin;
  return '';
})();

// ─── النسخة السحابية ───────────────────────────────────────────────────────
// التطبيق ده بيشتغل من أي مكان: بيقرا من السحابة بتوكن صاحب المحل (قراءة بس).
// لو اتفتح على شبكة المحل ومعاه توكن محلي، بيقرا من جهاز المحل الأول (أسرع
// وأكمل)، وبيرجع للسحابة لو المحل مش متاح.
const CLOUD_KEY = 'ocloud';
const SESSION_KEY = 'osession';
const CFG = window.OWNER_APP_CONFIG || {};
// جلسة Supabase Auth: التوكن القصير + توكن التجديد بيتخزنوا على الموبايل.
let session = (() => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; } })();
const cloudCfg = (() => {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(CLOUD_KEY) || 'null'); } catch (e) { return null; } })();
  if (saved && saved.ready) return saved;
  if (CFG.supabaseUrl && CFG.anonKey) return { ready: true, url: CFG.supabaseUrl, anonKey: CFG.anonKey };
  return null;
})();
function saveSession(s) {
  session = s;
  try { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); } catch (e) {}
}
const hasLocal = () => !!(T && API);

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = (v) => num(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
const int = (v) => Math.round(num(v)).toLocaleString('en-US');

function parseDate(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = String(v);
  if (/Z$|[+-]\d\d:?\d\d$/.test(s)) { const d = new Date(s); return isNaN(d) ? null : d; }
  const d = new Date(s.replace(' ', 'T'));
  return isNaN(d) ? null : d;
}
const p2 = (n) => String(n).padStart(2, '0');
function clock(v) { const d = parseDate(v); return d ? p2(d.getHours()) + ':' + p2(d.getMinutes()) : ''; }
function dayMonth(v) { const d = parseDate(v); return d ? p2(d.getDate()) + '/' + p2(d.getMonth() + 1) : ''; }
function stamp(v) { const d = parseDate(v); return d ? dayMonth(d) + ' · ' + clock(d) : ''; }
function rel(v) {
  const d = parseDate(v);
  if (!d) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'دلوقتي';
  if (mins < 60) return 'من ' + mins + ' د';
  const h = Math.floor(mins / 60);
  if (h < 24) return 'من ' + h + ' س';
  const days = Math.floor(h / 24);
  if (days === 1) return 'امبارح';
  if (days < 30) return 'من ' + days + ' يوم';
  return dayMonth(d);
}
function moneyAr(v) { return money(v) + ' ج'; }
function orderWord(n) {
  const k = Math.abs(Math.round(num(n)));
  if (k === 1) return 'طلب';
  if (k === 2) return 'طلبين';
  return 'طلبات';
}
// عربي مصري: 1 فاتورة، 2 فاتورتين، 3 فواتير
function invoiceWord(n) {
  const k = Math.abs(Math.round(num(n)));
  if (k === 1) return 'فاتورة';
  if (k === 2) return 'فاتورتين';
  return 'فواتير';
}

const FINISHED = /تسليم|مرتجع|ملغ/;
const WAITING = /انتظار الاستلام|جاهز للاستلام/;
const RECEIVED = /استلام الطلب/;
const statusTone = (s) => WAITING.test(s || '') ? 'ok' : FINISHED.test(s || '') ? '' : RECEIVED.test(s || '') ? 'warn' : 'ink';

// ─── الاتصال ───────────────────────────────────────────────────────────────
class AuthError extends Error {}
function netError(e) {
  if (e && e.name === 'AuthError') return e;
  if (e && /Failed to fetch|NetworkError|Load failed/i.test(String(e.message || ''))) {
    return new Error('جهاز المحل مش متاح دلوقتي — اتأكد إن برنامج الترزي مفتوح في المحل، وإن الموبايل على نفس الشبكة أو على النت.');
  }
  return e;
}
async function localApi(path, body) {
  let r;
  try {
    r = await fetch((API || '') + '/api/owner/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + T, 'X-Device-Id': DEV_ID },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) { const n = netError(e); n.network = true; throw n; }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) {
    T = ''; try { localStorage.removeItem('otoken'); } catch (e) {}
    throw new AuthError(j.error || 'الوصول غير مسموح');
  }
  if (!r.ok) throw new Error(j.error || 'حصل خطأ في القراءة');
  return j;
}

// المحل الأول، والسحابة لما المحل ما يردّش.
async function api(path, body) {
  // على فيرسيل مفيش توكن محلي: السحابة على طول.
  if (!hasLocal()) { state.mode = 'cloud'; return cloudApi(path, body); }
  if (state.mode === 'cloud') return cloudApi(path, body);
  try {
    const out = await localApi(path, body);
    state.mode = 'local';
    return out;
  } catch (e) {
    if (e instanceof AuthError) throw e;
    if (e && e.network && cloudCfg && cloudCfg.ready) {
      state.mode = 'cloud';
      return cloudApi(path, body);
    }
    throw e;
  }
}

const AUTH_URL = () => cloudCfg.url + '/auth/v1';
const authHeaders = () => ({ 'Content-Type': 'application/json', apikey: cloudCfg.anonKey });

async function authPost(path, body) {
  const r = await fetch(AUTH_URL() + path, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.msg || j.error_description || j.message || 'تعذّر تسجيل الدخول');
  return j;
}

async function signIn(email, password) {
  const j = await authPost('/token?grant_type=password', { email, password });
  if (!j.access_token) throw new Error('تعذّر تسجيل الدخول');
  saveSession({ access: j.access_token, refresh: j.refresh_token, email, at: Date.now() });
  return j;
}

async function refreshSession() {
  if (!session || !session.refresh) throw new AuthError('سجّل الدخول من جديد');
  const j = await authPost('/token?grant_type=refresh_token', { refresh_token: session.refresh });
  if (!j.access_token) throw new AuthError('سجّل الدخول من جديد');
  saveSession({ access: j.access_token, refresh: j.refresh_token, email: session.email, at: Date.now() });
  return j.access_token;
}

// تغيير كلمة المرور من غير إيميل: بنتأكد من القديمة الأول، وبعدين بنحط الجديدة
// على الحساب نفسه بالجلسة الحالية.
async function changePassword(currentPw, newPw) {
  if (!session || !session.email) throw new AuthError('سجّل الدخول من جديد');
  let j;
  try { j = await authPost('/token?grant_type=password', { email: session.email, password: currentPw }); }
  catch (e) { throw new Error('كلمة المرور الحالية غلط'); }
  if (!j.access_token) throw new Error('كلمة المرور الحالية غلط');
  const r = await fetch(cloudCfg.url + '/auth/v1/user', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', apikey: cloudCfg.anonKey, Authorization: 'Bearer ' + (j.access_token || session.access) },
    body: JSON.stringify({ password: newPw })
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.msg || out.message || 'تعذّر تغيير كلمة المرور');
  saveSession({ access: j.access_token, refresh: j.refresh_token, email: session.email, at: Date.now() });
  return true;
}

async function cloudRpc(fn, params) {
  if (!cloudCfg || !cloudCfg.ready) throw new Error('التطبيق مش متظبط على السحابة');
  if (!session || !session.access) throw new AuthError('سجّل الدخول الأول');
  const call = (token) => fetch(cloudCfg.url + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cloudCfg.anonKey, Authorization: 'Bearer ' + token },
    body: JSON.stringify(params || {})
  });
  let r;
  try { r = await call(session.access); } catch (e) { throw netError(e); }
  if (r.status === 401) {
    // التوكن خلص: بنجدد مرة واحدة ونعيد.
    const fresh = await refreshSession();
    r = await call(fresh);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || j.hint || 'تعذّرت القراءة من السحابة');
  if (j && j.ok === false && j.error === 'unauthorized') throw new AuthError('الحساب مش مربوط بمحل — كلّم الدعم');
  return j;
}

function cloudOrder(o) {
  return {
    id: o.id, invoice_number: o.invoice_number, status: o.status, invoice_date: o.invoice_date,
    pickup_at: o.pickup_at, created_at: o.created_at, work_started_at: o.work_started_at,
    ready_at: o.ready_at, delivered_at: o.delivered_at,
    express_percent: num(o.express_percent), net_total: num(o.net_total), remaining: num(o.remaining),
    needs_pricing: !!o.needs_pricing, is_overdue: !!o.is_overdue,
    tailor_id: o.tailor_local_id, tailor_name: o.tailor_name,
    customer_name: o.customer_name, customer_phone: o.customer_phone,
    items: o.items || [], is_express: num(o.express_percent) > 0
  };
}

async function cloudApi(path) {
  const [name, qs] = path.split('?');
  const p = new URLSearchParams(qs || '');
  if (name === 'me') {
    const me = await cloudRpc('owner_me');
    state.lastSync = me.last_sync || null;
    state.profile = me.profile || {};
    return { name: (state.profile && state.profile.name) || (session && session.email) || 'صاحب المحل',
      deviceLabel: (session && session.email) || '', email: me.email || (session && session.email) || '',
      profile: state.profile, shop: me.shop || state.shop, build: 'cloud',
      cloud: { enabled: true, lastSyncAt: me.last_sync, queued: 0 } };
  }
  if (name === 'home') {
    const h = await cloudRpc('owner_home');
    state.lastSync = h.last_sync || null;
    return { cloud: true, shop: h.shop, date: todayStr(), orders: h.orders || {},
      deliveredToday: num(h.deliveredToday), pendingPricing: num(h.pendingPricing),
      tailorsWorking: num(h.tailorsWorking), customers: h.customers || { total: 0 },
      treasury: h.treasury || null, expenses: num(h.expenses), advances: num(h.advances),
      unpaid: num(h.unpaid), shift: h.shift || { open: false }, lastSync: h.last_sync };
  }
  if (name === 'orders') {
    const st = p.get('status') || 'active';
    const rows = await cloudRpc('owner_orders', {
      p_status: st, p_tailor: p.get('tailor') ? Number(p.get('tailor')) : null, p_q: p.get('q') || ''
    });
    return (rows || []).map(cloudOrder);
  }
  if (name === 'tailors') {
    const rows = await cloudRpc('owner_tailors');
    return (rows || []).map((t) => ({
      id: t.id, name: t.name, job_title: '', app: !!t.has_app,
      active: num(t.active), waiting: num(t.waiting), doneToday: num(t.done_today),
      express: num(t.express), overdue: num(t.overdue),
      monthCount: num(t.month_count), monthValue: num(t.month_value),
      avgHours: t.avg_hours == null ? null : num(t.avg_hours), lastActivity: t.last_at || null
    }));
  }
  if (name === 'customers') {
    const r = await cloudRpc('owner_customers', { p_q: p.get('q') || '' });
    return {
      count: num(r.count), balance: num(r.balance),
      rows: (r.rows || []).map((c) => ({ id: c.id, name: c.name, phone: c.phone, points: num(c.points), orders: num(c.orders), last_order: c.last_order, balance: num(c.balance) }))
    };
  }
  if (name === 'invoices') {
    const all = (await cloudRpc('owner_orders', { p_status: 'all', p_q: p.get('q') || '' })).map(cloudOrder);
    const from = p.get('from') || '', to = p.get('to') || '';
    const rows = all.filter((o) => (!from || String(o.invoice_date) >= from) && (!to || String(o.invoice_date) <= to));
    return {
      from, to,
      totals: {
        count: rows.length,
        net: rows.reduce((s2, o) => s2 + num(o.net_total), 0),
        paid: rows.reduce((s2, o) => s2 + Math.max(0, num(o.net_total) - num(o.remaining)), 0),
        remaining: rows.reduce((s2, o) => s2 + num(o.remaining), 0)
      },
      rows: rows.slice(0, 100)
    };
  }
  if (name === 'invoice') {
    const id = Number(p.get('id'));
    const all = (await cloudRpc('owner_orders', { p_status: 'all' })).map(cloudOrder);
    const o = all.find((x) => x.id === id);
    if (!o) throw new Error('الفاتورة مش موجودة في السحابة');
    return {
      invoice: {
        id: o.id, invoice_number: o.invoice_number, status: o.status, invoice_date: o.invoice_date,
        pickup_at: o.pickup_at, net_total: o.net_total, remaining: o.remaining,
        amount_paid: Math.max(0, num(o.net_total) - num(o.remaining)), payment_method: '',
        customer_name: o.customer_name, customer_phone: o.customer_phone, tailor_name: o.tailor_name,
        express_percent: o.express_percent, express_amount: 0, notes: '',
        created_at: o.created_at, work_started_at: o.work_started_at, ready_at: o.ready_at, delivered_at: o.delivered_at
      },
      items: (o.items || []).map((it) => ({ service_name: it.service_name, category_name: '', quantity: it.quantity, total: 0 })),
      payments: []
    };
  }
  if (name === 'customer') {
    const id = p.get('id');
    const r = await cloudRpc('owner_customer', { p_id: id });
    if (!r || r.ok === false) throw new Error('العميل مش موجود في السحابة');
    const c = r.customer || {};
    return {
      customer: { id: c.id, name: c.name, phone: c.phone, current_balance: num(c.current_balance), points_balance: num(c.points_balance), address: '' },
      orders: r.orders || []
    };
  }
  if (name === 'activity') {
    const [active, overdue, express] = await Promise.all([
      cloudRpc('owner_orders', { p_status: 'active' }),
      cloudRpc('owner_orders', { p_status: 'overdue' }),
      cloudRpc('owner_orders', { p_status: 'express' })
    ]);
    return {
      pendingPricing: (active || []).filter((o) => o.needs_pricing).map((o) => ({
        id: o.id, invoice_number: o.invoice_number, created_at: o.created_at, pickup_at: o.pickup_at,
        express_percent: num(o.express_percent), customer_name: o.customer_name, tailor_name: o.tailor_name,
        items_count: (o.items || []).length
      })),
      chats: [], chatsUnavailable: true,
      overdue: (overdue || []).map((o) => ({ id: o.id, invoice_number: o.invoice_number, pickup_at: o.pickup_at, status: o.status, customer_name: o.customer_name, tailor_name: o.tailor_name })),
      express: (express || []).map((o) => ({ id: o.id, invoice_number: o.invoice_number, pickup_at: o.pickup_at, status: o.status, express_percent: num(o.express_percent), customer_name: o.customer_name, tailor_name: o.tailor_name }))
    };
  }
  if (name === 'money') {
    const date = p.get('date') || '';
    const m = await cloudRpc('owner_money', { p_date: date || null });
    state.lastSync = m.last_sync || state.lastSync;
    return m;
  }
  if (name === 'unpair') throw new Error('فك الربط محتاج جهاز المحل — افتح التطبيق على شبكة المحل أو استخدم الإعدادات.');
  throw new Error('مش متاح من السحابة');
}

// ─── الهيكل العام ──────────────────────────────────────────────────────────
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
  work: '<rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M8 2v4M16 2v4M3 10h18M8 14h3M8 18h6"/>',
  scissors: '<circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8.2 7.6 20 18M8.2 16.4 20 6"/>',
  money: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6 12h.01M18 12h.01"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'
};
function tabs(on) {
  const items = [['home', 'الرئيسية', ICONS.home], ['orders', 'الشغل', ICONS.work], ['tailors', 'الصنايعية', ICONS.scissors], ['money', 'الفلوس', ICONS.money], ['more', 'المزيد', ICONS.more]];
  return `<div class="tabs">${items.map(([k, l, ic]) => `<button class="${k === on ? 'on' : ''}" onclick="go('${k}')"><svg viewBox="0 0 24 24">${ic}</svg><span>${l}</span></button>`).join('')}</div>`;
}
function topbar(sub) {
  const cloudBar = state.mode === 'cloud'
    ? `<div class="cloudbar"><span>بتقرا من السحابة${state.lastSync ? ' — آخر تحديث من المحل ' + rel(state.lastSync) : ''}</span><button onclick="refresh()">تحديث</button></div>`
    : '';
  return `<div class="topbar"><img src="el-tarzy-logo.svg" alt="الترزي">
    <div class="who"><b>${esc(state.shop || 'المحل')}</b><span>${esc(sub || '')}</span></div>
    <button class="icon-btn" onclick="refresh()" aria-label="تحديث"><svg viewBox="0 0 24 24">${ICONS.refresh}</svg></button>
  </div>${cloudBar}`;
}
function errorBox(msg) { return `<div class="err-box">${esc(msg)}</div>`; }
function empty(msg) { return `<div class="empty">${esc(msg)}</div>`; }

const state = { view: 'home', tab: 'home', shop: '', orderFilter: 'active', orderQ: '', tailorId: 0, range: 1, invQ: '', custQ: '', moneyDate: '', dateLabel: 'النهاردة' };

function go(view, opts = {}) {
  if (view !== 'invoice' && view !== 'customer') state.back = view;
  state.view = view;
  if (opts.tab) state.tab = opts.tab;
  if (opts.tailorId !== undefined) state.tailorId = Number(opts.tailorId) || 0;
  if (opts.filter) state.orderFilter = opts.filter;
  window.scrollTo(0, 0);
  const fn = {
    home, orders, tailors, money: moneyScreen, more, invoices, customers, activity, invoice: invoiceDetail, customer: customerDetail, account
  }[view];
  if (fn) fn(opts).catch(renderError);
}

function renderError(e) {
  if (e instanceof AuthError) { saveSession(null); return loginScreen(e.message); }
  app.innerHTML = `${topbar('مشكلة في الاتصال')}${errorBox(e.message || 'حصل خطأ')}<button class="back" onclick="refresh()">حاول تاني</button>${tabs(state.tab)}`;
}
function refresh() {
  if (!(session && session.access)) return loginScreen();
  go(state.view, {});
}

// ─── الربط ────────────────────────────────────────────────────────────────
// ─── الدخول ────────────────────────────────────────────────────────────────
function loginScreen(msg) {
  app.innerHTML = `<div class="pair">
    <div class="brand"><img src="el-tarzy-logo.svg" alt="الترزي"></div>
    <h1>تطبيق صاحب المحل</h1>
    <div class="note">كل شغل المحل في موبايلك: الطلبات، التوصيل، الصنايعية والعملاء.</div>
    <label>البريد الإلكتروني</label>
    <input id="em" dir="ltr" inputmode="email" autocomplete="username" spellcheck="false" placeholder="name@example.com">
    <label>كلمة المرور</label>
    <input id="pw" type="password" autocomplete="current-password" placeholder="••••••••">
    <div class="err" id="le">${esc(msg || '')}</div>
    <button class="btn" id="lgo">دخول</button>
    <button class="btn ghost" id="lforgot" style="margin-top:8px">نسيت كلمة المرور؟</button>
  </div>`;
  const go2 = async () => {
    const email = ($('#em').value || '').trim();
    const pw = $('#pw').value || '';
    if (!email || !pw) { $('#le').textContent = 'اكتب الإيميل وكلمة المرور'; return; }
    $('#lgo').disabled = true; $('#lgo').textContent = 'بنفتح…';
    try {
      await signIn(email, pw);
      await api('me');
      state.meLoaded = false;
      go('home');
    } catch (e) {
      if (e instanceof AuthError) {
        $('#le').textContent = 'الحساب ده مش مربوط بمحل. كلّم الدعم عشان يتربط.';
      } else {
        $('#le').textContent = /Invalid login|invalid_grant/i.test(e.message || '') ? 'الإيميل أو كلمة المرور غلط' : (e.message || 'تعذّر الدخول');
      }
      $('#lgo').disabled = false; $('#lgo').textContent = 'دخول';
    }
  };
  $('#lgo').onclick = go2;
  $('#pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') go2(); });
  // مفيش إيميل بيتقرأ على الحساب ده، فمفيش لينك بيتغير بكلمة المرور من الإيميل.
  // التغيير بيتم من جوه التطبيق (الحساب ← كلمة المرور)، ولو اتنسيت خالص بنحطها
  // من لوحة الإدارة.
  $('#lforgot').onclick = () => {
    const e = $('#le');
    e.style.color = '';
    e.textContent = 'غيّرها من «الحساب ← كلمة المرور» بعد الدخول. لو نسيتها خالص، كلّم اللي بيدير التطبيق يحطلك واحدة جديدة.';
  };
}

// ─── الرئيسية ─────────────────────────────────────────────────────────────
async function home() {
  state.tab = 'home';
  const [h, me] = await Promise.all([api('home'), state.meLoaded ? Promise.resolve(null) : api('me').catch(() => null)]);
  if (me) {
    state.meLoaded = true;
    if (me.shop) state.shop = me.shop;
    if (me.cloud && me.cloud.ready) {
      cloudCfg = me.cloud;
      try { localStorage.setItem(CLOUD_KEY, JSON.stringify(cloudCfg)); } catch (e) {}
    }
    if (me.cloud && me.cloud.lastSyncAt) state.lastSync = me.cloud.lastSyncAt;
  }
  state.home = h;
  const o = h.orders;
  if (h.cloud) return cloudHome(h);
  app.innerHTML = `${topbar('النهاردة ' + dayMonth(h.date))}
    <div class="hero">
      <div class="kicker">مبيعات النهاردة</div>
      <div class="big">${money(h.sales.total)}<small>ج</small></div>
      <div class="meta">
        <span><b>${int(h.sales.count)}</b> ${invoiceWord(h.sales.count)}</span>
        <span>مدفوع <b>${money(h.sales.paid)}</b></span>
        <span>باقي <b>${money(h.sales.remaining)}</b></span>
      </div>
    </div>
    <div class="grid2">
      <div class="stat dark"><div class="lbl">صافي الدرج</div><div class="val">${money(h.treasury.drawer.today)}<small>ج</small></div><div class="hint">الرصيد ${money(h.treasury.drawer.balance)} ج</div></div>
      <div class="stat"><div class="lbl">فودافون كاش</div><div class="val">${money(h.treasury.vodafone.today)}<small>ج</small></div><div class="hint">الرصيد ${money(h.treasury.vodafone.balance)} ج</div></div>
      <div class="stat"><div class="lbl">إنستا باي</div><div class="val">${money(h.treasury.instapay.today)}<small>ج</small></div><div class="hint">الرصيد ${money(h.treasury.instapay.balance)} ج</div></div>
      <div class="stat red"><div class="lbl">مصروفات النهاردة</div><div class="val">${money(h.expenses)}<small>ج</small></div><div class="hint">سلف ${money(h.advances)} ج</div></div>
    </div>
    <h2>الشغل دلوقتي <button class="more" onclick="go('orders')">الكل</button></h2>
    <div class="quick">
      <div class="qcell" onclick="go('orders',{filter:'received'})"><b>${int(o.received)}</b><span>استلام</span></div>
      <div class="qcell ink" onclick="go('orders',{filter:'working'})"><b>${int(o.working)}</b><span>تحت الشغل</span></div>
      <div class="qcell" onclick="go('orders',{filter:'waiting'})"><b>${int(o.waiting)}</b><span>انتظار</span></div>
      <div class="qcell ${o.overdue ? 'alert' : ''}" onclick="go('orders',{filter:'overdue'})"><b>${int(o.overdue)}</b><span>متأخر</span></div>
      <div class="qcell" onclick="go('orders',{filter:'express'})"><b>${int(o.express)}</b><span>مستعجل</span></div>
    </div>
    <h2>محتاج انتباهك</h2>
    <div class="list">
      <button class="row" onclick="go('activity')"><div class="main"><div class="t1">فواتير معلقة محتاجة تسعير</div><div class="t2">اللي الصنايعية عملوه من موبايلهم</div></div><div class="side"><div class="num ${h.pendingPricing ? 'red' : ''}">${int(h.pendingPricing)}</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('activity')"><div class="main"><div class="t1">رسايل من العملاء</div><div class="t2">مستنية رد من المحل</div></div><div class="side"><div class="num ${h.unreadChats ? 'red' : ''}">${int(h.unreadChats)}</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('invoices')"><div class="main"><div class="t1">فلوس آجلة على العملاء</div><div class="t2">إجمالي الباقي في الفواتير</div></div><div class="side"><div class="num">${money(h.unpaid)}</div><div class="tiny">ج</div></div><div class="chev">›</div></button>
    </div>
    <h2>المحل</h2>
    <div class="list">
      <div class="row"><div class="main"><div class="t1">${h.shift && h.shift.open ? 'الوردية مفتوحة' : 'مفيش وردية مفتوحة'}</div><div class="t2">${h.shift && h.shift.open ? esc(h.shift.employee || '') + ' · من ' + clock(h.shift.start) : 'افتح وردية من جهاز المحل'}</div></div><div class="side"><span class="badge ${h.shift && h.shift.open ? 'ok' : ''}">${h.shift && h.shift.open ? 'شغالة' : 'مقفولة'}</span></div></div>
      <button class="row" onclick="go('tailors')"><div class="main"><div class="t1">الصنايعية</div><div class="t2">شغالين على ${int(h.tailorsWorking)} صنايعي دلوقتي</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('customers')"><div class="main"><div class="t1">العملاء</div><div class="t2">${int(h.customers.total)} عميل · ${int(h.customers.newToday)} جديد النهاردة</div></div><div class="chev">›</div></button>
    </div>
    ${tabs('home')}`;
}

// ─── الرئيسية في وضع السحابة ───────────────────────────────────────────────
// الفلوس مش في السحابة، فالرئيسية هنا بتركّز على الشغل والتوصيل.
function cloudHome(h) {
  const o = h.orders || {};
  const t = h.treasury;
  app.innerHTML = `${topbar('من السحابة')}
    ${(!isStandalone() && (installEvt || isIOS()) && !installHidden()) ? `<div class="installbar">
      <div class="txt"><b>ثبّت التطبيق على موبايلك</b><span>يفتح لوحده من غير شريط المتصفح</span></div>
      <button onclick="installApp()">تثبيت</button>
      <button class="x" onclick="hideInstall();go('home')" aria-label="إخفاء">✕</button>
    </div>` : ''}
    <div class="hero">
      <div class="kicker">الشغل في المحل دلوقتي</div>
      <div class="big">${int(o.active)}<small>${orderWord(o.active)}</small></div>
      <div class="meta">
        <span>اتسلم النهاردة <b>${int(h.deliveredToday)}</b></span>
        <span>مستعجل <b>${int(o.express)}</b></span>
        <span>متأخر <b>${int(o.overdue)}</b></span>
      </div>
    </div>
    <div class="quick">
      <div class="qcell" onclick="go('orders',{filter:'received'})"><b>${int(o.received)}</b><span>استلام</span></div>
      <div class="qcell ink" onclick="go('orders',{filter:'working'})"><b>${int(o.working)}</b><span>تحت الشغل</span></div>
      <div class="qcell" onclick="go('orders',{filter:'waiting'})"><b>${int(o.waiting)}</b><span>انتظار</span></div>
      <div class="qcell ${o.overdue ? 'alert' : ''}" onclick="go('orders',{filter:'overdue'})"><b>${int(o.overdue)}</b><span>متأخر</span></div>
      <div class="qcell" onclick="go('orders',{filter:'express'})"><b>${int(o.express)}</b><span>مستعجل</span></div>
    </div>
    ${t ? `<h2>فلوس النهاردة <button class="more" onclick="go('money')">التفاصيل</button></h2>
    <div class="grid2">
      <div class="stat dark"><div class="lbl">صافي الدرج</div><div class="val">${money(t.drawer.today)}<small>ج</small></div><div class="hint">الرصيد ${money(t.drawer.balance)} ج</div></div>
      <div class="stat"><div class="lbl">فودافون كاش</div><div class="val">${money(t.vodafone.today)}<small>ج</small></div><div class="hint">الرصيد ${money(t.vodafone.balance)} ج</div></div>
      <div class="stat"><div class="lbl">إنستا باي</div><div class="val">${money(t.instapay.today)}<small>ج</small></div><div class="hint">الرصيد ${money(t.instapay.balance)} ج</div></div>
      <div class="stat red"><div class="lbl">مصروفات النهاردة</div><div class="val">${money(h.expenses)}<small>ج</small></div><div class="hint">سلف ${money(h.advances)} ج</div></div>
    </div>` : ''}
    <h2>محتاج انتباهك</h2>
    <div class="list">
      <button class="row" onclick="go('activity')"><div class="main"><div class="t1">فواتير معلقة محتاجة تسعير</div><div class="t2">اللي الصنايعية عملوه من موبايلهم</div></div><div class="side"><div class="num ${h.pendingPricing ? 'red' : ''}">${int(h.pendingPricing)}</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('orders',{filter:'overdue'})"><div class="main"><div class="t1">طلبات متأخرة عن ميعادها</div><div class="t2">مستنية تتسلم</div></div><div class="side"><div class="num ${o.overdue ? 'red' : ''}">${int(o.overdue)}</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('customers')"><div class="main"><div class="t1">العملاء</div><div class="t2">${int((h.customers || {}).total)} عميل · آجل ${money(h.unpaid)} ج</div></div><div class="chev">›</div></button>
    </div>
    <h2>المحل</h2>
    <div class="list">
      <button class="row" onclick="go('tailors')"><div class="main"><div class="t1">الصنايعية</div><div class="t2">شغالين على ${int(h.tailorsWorking)} صنايعي دلوقتي</div></div><div class="chev">›</div></button>
      <div class="row"><div class="main"><div class="t1">آخر تحديث من المحل</div><div class="t2">${state.lastSync ? stamp(state.lastSync) + ' (' + rel(state.lastSync) + ')' : 'لسه مفيش مزامنة'}</div></div></div>
      <button class="row" onclick="go('money')"><div class="main"><div class="t1">الفلوس</div><div class="t2">الدرج والمصروفات والسلف والورديات</div></div><div class="chev">›</div></button>
    </div>
    ${tabs('home')}`;
}

// ─── الشغل ────────────────────────────────────────────────────────────────
const ORDER_FILTERS = [['active', 'الكل'], ['received', 'استلام'], ['working', 'تحت الشغل'], ['waiting', 'انتظار'], ['overdue', 'متأخر'], ['express', 'مستعجل'], ['done', 'خلص النهاردة']];
async function orders(opts = {}) {
  state.tab = 'orders';
  if (opts.tailorId !== undefined) state.tailorId = Number(opts.tailorId) || 0;
  if (opts.filter) state.orderFilter = opts.filter;
  const qs = new URLSearchParams({ status: state.orderFilter, q: state.orderQ });
  if (state.tailorId) qs.set('tailor', state.tailorId);
  const [list, tl] = await Promise.all([api('orders?' + qs.toString()), api('tailors')]);
  const tailor = tl.find((t) => t.id === state.tailorId);
  app.innerHTML = `${topbar(tailor ? 'شغل ' + tailor.name : 'كل الشغل')}
    <h1>الشغل</h1>
    <div class="search"><input id="oq" placeholder="رقم فاتورة أو اسم عميل أو تليفون" value="${esc(state.orderQ)}"></div>
    <div class="chips">${ORDER_FILTERS.map(([k, l]) => `<button class="chip ${state.orderFilter === k ? 'on' : ''}" onclick="go('orders',{filter:'${k}'})">${l}</button>`).join('')}</div>
    ${state.tailorId ? `<div class="chips"><button class="chip on" onclick="go('orders',{tailorId:0})">${esc(tailor ? tailor.name : 'صنايعي')} ✕</button></div>` : ''}
    ${list.length ? list.map(orderCard).join('') : empty(state.orderFilter === 'done' ? 'مفيش شغل خلص النهاردة' : 'مفيش طلبات في الحالة دي')}
    ${tabs('orders')}`;
  const inp = $('#oq');
  if (inp) {
    let tmr = null;
    inp.oninput = () => { clearTimeout(tmr); tmr = setTimeout(() => { state.orderQ = inp.value.trim(); orders().catch(renderError); }, 350); };
  }
}

function orderCard(o) {
  const items = (o.items || []).map((i) => `${i.service_name || ''}${num(i.quantity) > 1 ? ' ×' + i.quantity : ''}`).filter(Boolean).join(' · ');
  const pick = o.pickup_at ? `${dayMonth(o.pickup_at)} · ${clock(o.pickup_at)}` : '';
  return `<div class="order ${o.is_express ? 'express' : ''}" onclick="go('invoice',{id:${o.id}})">
    <div class="head"><span class="no">${esc(o.invoice_number || '')}</span>
      ${o.is_express ? '<span class="badge warn">⚡ مستعجل</span>' : ''}
      ${o.is_overdue ? '<span class="badge red">متأخر</span>' : ''}
      ${o.needs_pricing ? '<span class="badge warn">محتاج تسعير</span>' : ''}
      <span class="badge ${statusTone(o.status)}">${esc(o.status || '')}</span></div>
    <div class="who">${esc(o.customer_name || 'بدون عميل')}</div>
    <div class="line"><span>الخياط: <b>${esc(o.tailor_name || 'غير محدد')}</b></span><span>${pick ? 'استلام ' + pick : 'مفيش ميعاد'}</span></div>
    ${items ? `<div class="items">${esc(items)}</div>` : ''}
    <div class="foot"><span>${o.work_started_at ? 'بدأ ' + rel(o.work_started_at) : 'لسه ما بدأش'}</span>
      <span class="num ${num(o.remaining) > 0 ? 'red' : ''}">${num(o.net_total) > 0 ? money(o.net_total) + ' ج' : 'السعر يحدده المحل'}</span></div>
  </div>`;
}

// ─── الصنايعية ────────────────────────────────────────────────────────────
async function tailors() {
  state.tab = 'tailors';
  const list = await api('tailors');
  app.innerHTML = `${topbar('الصنايعية')}
    <h1>الصنايعية</h1>
    <div class="sub">الشغل اللي في إيد كل واحد، واللي خلصه النهاردة، وشغله الشهر ده.</div>
    ${list.length ? list.map((t) => `<div class="tailor" onclick="go('orders',{tailorId:${t.id}})">
      <div class="head"><div class="name">${esc(t.name)}</div>
        ${t.app ? '<span class="badge ink">عليه تطبيق</span>' : '<span class="badge">بدون تطبيق</span>'}
        ${t.overdue ? '<span class="badge red">متأخر ' + int(t.overdue) + '</span>' : ''}</div>
      <div class="mini">
        <div>في إيده<b class="${t.active ? '' : ''}">${int(t.active)}</b></div>
        <div>انتظار الاستلام<b>${int(t.waiting)}</b></div>
        <div>خلص النهاردة<b>${int(t.doneToday)}</b></div>
        <div>فواتير الشهر<b>${int(t.monthCount)}</b></div>
      </div>
      <div class="mini">
        <div>قيمة شغله الشهر ده<b>${money(t.monthValue)} ج</b></div>
        <div>متوسط الوقت<b>${t.avgHours == null ? '—' : (t.avgHours + ' س')}</b></div>
        <div>آخر حركة<b>${t.lastActivity ? rel(t.lastActivity) : '—'}</b></div>
      </div>
    </div>`).join('') : empty(state.mode === 'cloud' ? 'مفيش صنايعية متزامنين لسه — هيظهروا بعد أول مزامنة من المحل' : 'مفيش صنايعية مسجلين على النظام')}
    ${tabs('tailors')}`;
}

// ─── الفلوس ───────────────────────────────────────────────────────────────
async function moneyScreen() {
  state.tab = 'money';
  const date = state.moneyDate || '';
  const m = await api('money' + (date ? '?date=' + encodeURIComponent(date) : ''));
  const isToday = !date;
  app.innerHTML = `${topbar(isToday ? 'فلوس النهاردة' : 'فلوس يوم ' + dayMonth(m.date))}
    <h1>الفلوس</h1>
    <div class="seg">
      <button class="${isToday ? 'on' : ''}" onclick="setMoneyDate('')">النهاردة</button>
      <button class="${!isToday ? 'on' : ''}" onclick="setMoneyDate('${yesterday()}')">امبارح</button>
    </div>
    <div class="grid2">
      <div class="stat dark"><div class="lbl">صافي الدرج</div><div class="val">${money(m.drawer.net)}<small>ج</small></div><div class="hint">داخل ${money(m.drawer.in)} · خارج ${money(m.drawer.out)}</div></div>
      <div class="stat"><div class="lbl">فودافون كاش</div><div class="val">${money(m.vodafone.net)}<small>ج</small></div><div class="hint">رصيد ${money(m.vodafone.balance)} ج</div></div>
      <div class="stat"><div class="lbl">إنستا باي</div><div class="val">${money(m.instapay.net)}<small>ج</small></div><div class="hint">رصيد ${money(m.instapay.balance)} ج</div></div>
      <div class="stat red"><div class="lbl">آجل على العملاء</div><div class="val">${money(m.unpaid.total)}<small>ج</small></div><div class="hint">${int(m.unpaid.invoices)} ${invoiceWord(m.unpaid.invoices)}</div></div>
    </div>
    <h2>مصروفات ${isToday ? 'النهاردة' : 'اليوم'} <span class="badge">${money(m.expenses.total)} ج</span></h2>
    <div class="list">${m.expenses.rows.length ? m.expenses.rows.map((x) => `<div class="row"><div class="main"><div class="t1">${esc(x.type_name || 'مصروف')}</div><div class="t2">${esc(x.description || '')}${x.employee_name ? ' · ' + esc(x.employee_name) : ''}${x.time ? ' · ' + String(x.time).slice(0, 5) : ''}</div></div><div class="side"><div class="num red">${money(x.amount)}</div></div></div>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش مصروفات</div></div></div>`}</div>
    <h2>سلف <span class="badge">${money(m.advances.total)} ج</span></h2>
    <div class="list">${m.advances.rows.length ? m.advances.rows.map((x) => `<div class="row"><div class="main"><div class="t1">${esc(x.employee_name || '')}</div><div class="t2">${esc(x.notes || 'سلفة')}</div></div><div class="side"><div class="num">${money(x.amount)}</div></div></div>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش سلف</div></div></div>`}</div>
    ${m.returns.length ? `<h2>مرتجعات</h2><div class="list">${m.returns.map((r) => `<div class="row"><div class="main"><div class="t1">فاتورة ${esc(r.invoice_number || '')}</div><div class="t2">${esc([r.customer_name, r.notes].filter(Boolean).join(' · '))}</div></div><div class="side"><div class="num red">${money(r.total_returned)}</div></div></div>`).join('')}</div>` : ''}
    <h2>حركة الخزينة</h2>
    <div class="list">${m.movements.length ? m.movements.map((x) => `<div class="row"><div class="main"><div class="t1">${esc(x.description || x.type || '')}</div><div class="t2">${esc(x.treasury_type || '')}${x.time ? ' · ' + String(x.time).slice(0, 5) : ''}</div></div><div class="side"><div class="num ${x.type === 'إيراد' ? '' : 'red'}">${x.type === 'إيراد' ? '+' : '−'}${money(x.amount)}</div></div></div>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش حركة</div></div></div>`}</div>
    <h2>الوردية</h2>
    <div class="list"><div class="row"><div class="main"><div class="t1">${m.shift.open ? 'مفتوحة — ' + esc(m.shift.employee || '') : 'مفيش وردية مفتوحة'}</div><div class="t2">${m.shift.open ? 'من ' + clock(m.shift.start) + ' · رصيد افتتاحي ' + money(m.shift.openingCash) + ' ج · ' + int(m.shift.invoices) + ' فاتورة' : 'افتح وردية من جهاز المحل'}</div></div></div></div>
    <h2>الشهر</h2>
    <div class="list"><div class="row"><div class="main"><div class="t1">مرتبات مدفوعة الشهر ده</div><div class="t2">إجمالي اللي اتصرف</div></div><div class="side"><div class="num">${money(m.salariesMonth)}</div><div class="tiny">ج</div></div></div></div>
    ${tabs('money')}`;
}
function yesterday() {
  const d = new Date(); d.setDate(d.getDate() - 1);
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
}
function setMoneyDate(v) { state.moneyDate = v; go('money'); }

// ─── المزيد ───────────────────────────────────────────────────────────────
async function more() {
  state.tab = 'more';
  app.innerHTML = `${topbar('كل حاجة في المحل')}
    <h1>المزيد</h1>
    <div class="list">
      <button class="row" onclick="go('invoices')"><div class="main"><div class="t1">الفواتير</div><div class="t2">كل الفواتير بإجماليها ومدفوعها وباقيها</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('customers')"><div class="main"><div class="t1">العملاء</div><div class="t2">الأرصدة والنقاط وآخر طلب لكل عميل</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('activity')"><div class="main"><div class="t1">محتاج انتباهك</div><div class="t2">معلقة، رسايل، متأخرات، ومستعجل</div></div><div class="chev">›</div></button>
      <button class="row" onclick="go('account')"><div class="main"><div class="t1">البروفايل والحساب</div><div class="t2">اسمك وصورتك وكلمة المرور والمزامنة</div></div><div class="chev">›</div></button>
    </div>
    ${tabs('more')}`;
}

// ─── الفواتير ─────────────────────────────────────────────────────────────
const RANGES = [[1, 'النهاردة'], [7, '٧ أيام'], [30, '٣٠ يوم']];
async function invoices() {
  const to = todayStr();
  const from = shiftDate(-(state.range - 1));
  const qs = new URLSearchParams({ from, to, q: state.invQ });
  const r = await api('invoices?' + qs.toString());
  app.innerHTML = `${topbar('الفواتير')}
    <div class="detail-top"><button class="back" onclick="go('more')">‹ رجوع</button><h1 style="margin:0">الفواتير</h1></div>
    <div class="search"><input id="iq" placeholder="رقم فاتورة أو اسم عميل أو تليفون" value="${esc(state.invQ)}"></div>
    <div class="seg">${RANGES.map(([d, l]) => `<button class="${state.range === d ? 'on' : ''}" onclick="setRange(${d})">${l}</button>`).join('')}</div>
    <div class="grid2">
      <div class="stat"><div class="lbl">عدد الفواتير</div><div class="val">${int(r.totals.count)}</div></div>
      <div class="stat dark"><div class="lbl">إجمالي الصافي</div><div class="val">${money(r.totals.net)}<small>ج</small></div></div>
      <div class="stat"><div class="lbl">المدفوع</div><div class="val">${money(r.totals.paid)}<small>ج</small></div></div>
      <div class="stat red"><div class="lbl">الباقي</div><div class="val">${money(r.totals.remaining)}<small>ج</small></div></div>
    </div>
    <div class="list" style="margin-top:10px">${r.rows.length ? r.rows.map((i) => `<button class="row" onclick="go('invoice',{id:${i.id}})">
      <div class="main"><div class="t1">${esc(i.invoice_number || '')} · ${esc(i.customer_name || 'بدون عميل')}</div>
      <div class="t2">${dayMonth(i.invoice_date)} · ${esc(i.tailor_name || 'بدون خياط')} · ${esc(i.status || '')}${num(i.is_returned) ? ' · مرتجع' : ''}</div></div>
      <div class="side"><div class="num">${money(i.net_total)}</div><div class="tiny ${num(i.remaining) > 0 ? 'red' : ''}">${num(i.remaining) > 0 ? 'باقي ' + money(i.remaining) : 'مدفوعة'}</div></div></button>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش فواتير في المدة دي</div></div></div>`}</div>
    ${tabs('more')}`;
  const inp = $('#iq');
  let tmr = null;
  inp.oninput = () => { clearTimeout(tmr); tmr = setTimeout(() => { state.invQ = inp.value.trim(); invoices().catch(renderError); }, 350); };
}
function setRange(d) { state.range = d; go('invoices'); }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
function shiftDate(days) { const d = new Date(); d.setDate(d.getDate() + days); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }

// ─── العملاء ──────────────────────────────────────────────────────────────
async function customers() {
  const r = await api('customers?q=' + encodeURIComponent(state.custQ));
  app.innerHTML = `${topbar('العملاء')}
    <div class="detail-top"><button class="back" onclick="go('more')">‹ رجوع</button><h1 style="margin:0">العملاء</h1></div>
    <div class="search"><input id="cq" placeholder="اسم أو تليفون" value="${esc(state.custQ)}"></div>
    <div class="grid2">
      <div class="stat"><div class="lbl">عدد العملاء</div><div class="val">${int(r.count)}</div></div>
      <div class="stat red"><div class="lbl">إجمالي الأرصدة</div><div class="val">${r.balance == null ? '—' : money(r.balance)}<small>${r.balance == null ? '' : 'ج'}</small></div><div class="hint">${r.balance == null ? 'من المحل' : ''}</div></div>
    </div>
    <div class="list" style="margin-top:10px">${r.rows.length ? r.rows.map((c) => `<button class="row" onclick="go('customer',{id:${c.id}})">
      <div class="main"><div class="t1">${esc(c.name || '')}</div><div class="t2">${esc(c.phone || 'بدون تليفون')} · ${int(c.orders)} ${invoiceWord(c.orders)}${c.last_order ? ' · آخر طلب ' + dayMonth(c.last_order) : ''}</div></div>
      <div class="side"><div class="num ${num(c.balance) > 0 ? 'red' : ''}">${c.balance == null ? '—' : money(c.balance)}</div><div class="tiny">${int(c.points)} نقطة</div></div></button>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش عملاء بالاسم ده</div></div></div>`}</div>
    ${tabs('more')}`;
  const inp = $('#cq');
  let tmr = null;
  inp.oninput = () => { clearTimeout(tmr); tmr = setTimeout(() => { state.custQ = inp.value.trim(); customers().catch(renderError); }, 350); };
}

// ─── محتاج انتباهك ────────────────────────────────────────────────────────
async function activity() {
  const a = await api('activity');
  app.innerHTML = `${topbar('محتاج انتباهك')}
    <div class="detail-top"><button class="back" onclick="go('home')">‹ رجوع</button><h1 style="margin:0">محتاج انتباهك</h1></div>
    <h2>فواتير معلقة محتاجة تسعير <span class="badge">${int(a.pendingPricing.length)}</span></h2>
    <div class="list">${a.pendingPricing.length ? a.pendingPricing.map((x) => `<button class="row" onclick="go('invoice',{id:${x.id}})">
      <div class="main"><div class="t1">${esc(x.invoice_number || '')} · ${esc(x.tailor_name || 'صنايعي')}</div>
      <div class="t2">${esc(x.customer_name || 'بدون عميل')} · ${int(x.items_count)} بند${x.express_percent ? ' · ⚡ مستعجل' : ''} · ${rel(x.created_at)}</div></div>
      <div class="side"><span class="badge warn">سعّرها</span></div></button>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش حاجة معلقة</div></div></div>`}</div>
    <h2>رسايل عملاء مستنية رد <span class="badge">${int(a.chats.length)}</span></h2>
    ${a.chatsUnavailable ? `<div class="card"><div class="sub" style="margin:0">رسايل العملاء بتتفتح من المحل.</div></div>` : ''}
    <div class="list">${a.chats.length ? a.chats.map((c) => `<div class="row"><div class="main"><div class="t1">${esc(c.name || '')} <span class="badge red">${int(c.unread)}</span></div><div class="t2">${esc(String(c.last_body || '').slice(0, 60))}</div></div><div class="side"><div class="tiny">${rel(c.last_at)}</div></div></div>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش رسايل مستنية</div></div></div>`}</div>
    <h2>طلبات متأخرة عن ميعادها <span class="badge red">${int(a.overdue.length)}</span></h2>
    <div class="list">${a.overdue.length ? a.overdue.map((x) => `<button class="row" onclick="go('invoice',{id:${x.id}})">
      <div class="main"><div class="t1">${esc(x.invoice_number || '')} · ${esc(x.customer_name || '')}</div><div class="t2">${esc(x.tailor_name || 'بدون خياط')} · ميعاد ${stamp(x.pickup_at)}</div></div>
      <div class="side"><span class="badge red">متأخر</span></div></button>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش تأخير</div></div></div>`}</div>
    <h2>مستعجل <span class="badge">${int(a.express.length)}</span></h2>
    <div class="list">${a.express.length ? a.express.map((x) => `<button class="row" onclick="go('invoice',{id:${x.id}})">
      <div class="main"><div class="t1">${esc(x.invoice_number || '')} · ${esc(x.customer_name || '')}</div><div class="t2">${esc(x.tailor_name || 'بدون خياط')} · ${esc(x.status || '')}</div></div>
      <div class="side"><span class="badge red">⚡ ${int(x.express_percent)}%</span></div></button>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش طلبات مستعجلة</div></div></div>`}</div>
    ${tabs(state.tab || 'home')}`;
}

// ─── فاتورة ───────────────────────────────────────────────────────────────
async function invoiceDetail(opts) {
  const d = await api('invoice?id=' + encodeURIComponent(opts.id));
  const i = d.invoice;
  const steps = [
    { k: 'استلام الطلب', at: i.created_at || i.invoice_date, done: true },
    { k: 'تحت الشغل', at: i.work_started_at, done: !!i.work_started_at },
    { k: 'في انتظار الاستلام', at: i.ready_at, done: !!i.ready_at },
    { k: 'تم التسليم', at: i.delivered_at, done: !!i.delivered_at }
  ];
  app.innerHTML = `${topbar('فاتورة')}
    <div class="detail-top"><button class="back" onclick="go('${state.back || 'orders'}')">‹ رجوع</button><h1 style="margin:0">${esc(i.invoice_number || 'فاتورة')}</h1></div>
    <div class="card">
      <div class="kv"><span>العميل</span><b>${esc(i.customer_name || 'بدون عميل')}</b></div>
      <div class="kv"><span>التليفون</span><b class="num">${esc(i.customer_phone || '—')}</b></div>
      <div class="kv"><span>الخياط</span><b>${esc(i.tailor_name || 'غير محدد')}</b></div>
      <div class="kv"><span>الحالة</span><b><span class="badge ${statusTone(i.status)}">${esc(i.status || '')}</span></b></div>
      <div class="kv"><span>التاريخ</span><b class="num">${dayMonth(i.invoice_date)}</b></div>
      ${i.pickup_at ? `<div class="kv"><span>ميعاد الاستلام</span><b class="num">${stamp(i.pickup_at)}</b></div>` : ''}
      ${num(i.express_percent) > 0 ? `<div class="kv"><span>مستعجل</span><b>+${int(i.express_percent)}% (${money(i.express_amount)} ج)</b></div>` : ''}
      <div class="kv"><span>الصافي</span><b class="num">${money(i.net_total)} ج</b></div>
      <div class="kv"><span>المدفوع</span><b class="num">${money(i.amount_paid)} ج</b></div>
      <div class="kv"><span>الباقي</span><b class="num ${num(i.remaining) > 0 ? 'red' : ''}">${money(i.remaining)} ج</b></div>
      <div class="kv"><span>طريقة الدفع</span><b>${esc(i.payment_method || '')}</b></div>
    </div>
    <h2>البنود</h2>
    <div class="list">${d.items.length ? d.items.map((x) => `<div class="row"><div class="main"><div class="t1">${esc(x.service_name || '')}</div><div class="t2">${esc(x.category_name || '')} · عدد ${int(x.quantity)}</div></div><div class="side"><div class="num">${money(x.total)}</div></div></div>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش بنود مسجلة</div></div></div>`}</div>
    <h2>المراحل</h2>
    <div class="card"><ul class="timeline">${steps.map((s) => `<li class="${s.done ? 'done' : ''}">${esc(s.k)}<span class="when">${s.at ? stamp(s.at) : '—'}</span></li>`).join('')}</ul></div>
    ${d.payments.length ? `<h2>مدفوعات مسجلة</h2><div class="list">${d.payments.map((x) => `<div class="row"><div class="main"><div class="t1">${esc(x.description || x.type || '')}</div><div class="t2">${dayMonth(x.date)} · ${esc(x.treasury_type || '')}</div></div><div class="side"><div class="num">${money(x.amount)}</div></div></div>`).join('')}</div>` : ''}
    ${i.notes ? `<h2>ملاحظات</h2><div class="card">${esc(i.notes)}</div>` : ''}
    ${tabs('orders')}`;
}

async function customerDetail(opts) {
  const d = await api('customer?id=' + encodeURIComponent(opts.id));
  const c = d.customer;
  app.innerHTML = `${topbar('عميل')}
    <div class="detail-top"><button class="back" onclick="go('${state.back || 'customers'}')">‹ رجوع</button><h1 style="margin:0">${esc(c.name || '')}</h1></div>
    <div class="grid2">
      <div class="stat red"><div class="lbl">الرصيد</div><div class="val">${money(c.current_balance)}<small>ج</small></div></div>
      <div class="stat"><div class="lbl">النقاط</div><div class="val">${int(c.points_balance)}</div></div>
    </div>
    <div class="card" style="margin-top:8px">
      <div class="kv"><span>التليفون</span><b class="num">${esc(c.phone || '—')}</b></div>
      <div class="kv"><span>العنوان</span><b>${esc(c.address || '—')}</b></div>
    </div>
    <h2>آخر الطلبات</h2>
    <div class="list">${d.orders.length ? d.orders.map((o) => `<button class="row" onclick="go('invoice',{id:${o.id}})">
      <div class="main"><div class="t1">${esc(o.invoice_number || '')} · ${esc(o.status || '')}</div><div class="t2">${dayMonth(o.invoice_date)} · ${esc(o.tailor_name || 'بدون خياط')}</div></div>
      <div class="side"><div class="num">${money(o.net_total)}</div>${num(o.remaining) > 0 ? `<div class="tiny red">باقي ${money(o.remaining)}</div>` : ''}</div></button>`).join('') : `<div class="row"><div class="main"><div class="t2">مفيش طلبات</div></div></div>`}</div>
    ${tabs('more')}`;
}

// ─── الحساب ───────────────────────────────────────────────────────────────
async function account() {
  state.tab = 'more';
  const me = await api('me');
  state.shop = me.shop || state.shop;
  const pr = me.profile || {};
  const name = pr.name || '';
  const phone = pr.phone || '';
  const avatar = pr.avatar || '';
  const initial = (name || me.email || '?').trim().charAt(0);
  const cloud = me.cloud || null;
  const syncLine = cloud ? (cloud.enabled ? (cloud.lastSyncAt ? 'آخر مزامنة ' + rel(cloud.lastSyncAt) : 'المزامنة متظبطة') : 'المزامنة مقفولة') : 'مش معروف';
  app.innerHTML = `${topbar('البروفايل')}
    <div class="detail-top"><button class="back" onclick="go('more')">‹ رجوع</button><h1 style="margin:0">البروفايل</h1></div>
    <div class="card prof">
      <div class="avatar" id="av">${avatar ? `<img src="${esc(avatar)}" alt="">` : `<span>${esc(initial)}</span>`}</div>
      <div class="prof-main">
        <div class="pname">${esc(name || 'صاحب المحل')}</div>
        <div class="pshop">${esc(me.shop || '')}</div>
      </div>
      <label class="cam" for="avf">تغيير الصورة</label>
      <input id="avf" type="file" accept="image/*" style="display:none">
    </div>
    <h2>بياناتي</h2>
    <div class="card">
      <label class="flabel">الاسم</label>
      <input id="pfname" value="${esc(name)}" placeholder="اسمك زي ما يظهر في التطبيق">
      <label class="flabel">التليفون</label>
      <input id="pfphone" dir="ltr" inputmode="tel" value="${esc(phone)}" placeholder="01xxxxxxxxx">
      <label class="flabel">الإيميل (للدخول)</label>
      <input id="pfemail" dir="ltr" value="${esc(me.email || (session && session.email) || '')}" disabled>
      <div class="err" id="pfe"></div>
      <button class="btn" id="pfsave">حفظ البيانات</button>
    </div>
    <h2>كلمة المرور</h2>
    <div class="card">
      <label class="flabel">كلمة المرور الحالية</label>
      <input id="pw0" type="password" autocomplete="current-password" placeholder="••••••••">
      <label class="flabel">كلمة المرور الجديدة (٦ حروف على الأقل)</label>
      <input id="pw1" type="password" autocomplete="new-password" placeholder="••••••••">
      <input id="pw2" type="password" autocomplete="new-password" placeholder="اكتبها تاني">
      <div class="err" id="pwe"></div>
      <button class="btn" id="pwgo">تغيير كلمة المرور</button>
    </div>
    <h2>التطبيق</h2>
    <div class="card">
      <div class="kv"><span>المحل</span><b>${esc(me.shop || '')}</b></div>
      <div class="kv"><span>السحابة</span><b>${state.mode === 'cloud' ? 'بتقرا منها دلوقتي' : esc(syncLine)}</b></div>
      ${state.lastSync ? `<div class="kv"><span>آخر تحديث من المحل</span><b>${esc(rel(state.lastSync))}</b></div>` : ''}
      <div class="kv"><span>تثبيت التطبيق</span><b>${isStandalone() ? 'متثبت على الشاشة' : 'لسه مش متثبت'}</b></div>
      ${isStandalone() ? '' : '<button class="btn ghost2" id="pinst" style="margin-top:10px">تثبيت على الشاشة الرئيسية</button>'}
    </div>
    <button class="danger" onclick="unpairMe()">تسجيل الخروج</button>
    <div class="skel-note">الخروج بيمسح الجلسة من الموبايل ده بس؛ الحساب بيفضل زي ما هو.</div>
    ${tabs('more')}`;

  // ── الصورة
  let newAvatar = null;
  $('#avf').onchange = async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    try {
      newAvatar = await pickAvatar(f);
      $('#av').innerHTML = `<img src="${esc(newAvatar)}" alt="">`;
      $('#av').classList.add('dirty');
    } catch (e) { $('#pfe').textContent = e.message || 'الصورة مش مقروءة'; }
  };
  // ── البيانات
  $('#pfsave').onclick = async () => {
    const nm = ($('#pfname').value || '').trim();
    const ph = ($('#pfphone').value || '').trim();
    const err = $('#pfe');
    err.style.color = 'var(--red)';
    if (ph && !/^[0-9+\s-]{7,15}$/.test(ph)) { err.textContent = 'رقم التليفون مش مظبوط'; return; }
    $('#pfsave').disabled = true; $('#pfsave').textContent = 'بنحفظ…';
    try {
      const r = await cloudRpc('owner_profile_save', { p_name: nm, p_phone: ph, p_avatar: newAvatar });
      if (r && r.ok === false) throw new Error(r.error || 'تعذّر الحفظ');
      state.profile = (r && r.profile) || { name: nm, phone: ph, avatar: newAvatar || avatar };
      state.meLoaded = false;
      newAvatar = null;
      err.style.color = 'var(--ok)';
      err.textContent = 'اتحفظت.';
      $('#av').classList.remove('dirty');
    } catch (e) { err.textContent = e.message || 'تعذّر الحفظ'; }
    $('#pfsave').disabled = false; $('#pfsave').textContent = 'حفظ البيانات';
  };
  // ── كلمة المرور
  $('#pwgo').onclick = async () => {
    const cur = $('#pw0').value || '', a = $('#pw1').value || '', b = $('#pw2').value || '';
    const err = $('#pwe');
    err.style.color = 'var(--red)';
    if (!cur || !a) { err.textContent = 'اكتب الحالية والجديدة'; return; }
    if (a.length < 6) { err.textContent = 'الجديدة ٦ حروف على الأقل'; return; }
    if (a !== b) { err.textContent = 'الجديدة مش زي تأكيدها'; return; }
    $('#pwgo').disabled = true; $('#pwgo').textContent = 'بنغيّر…';
    try {
      await changePassword(cur, a);
      err.style.color = 'var(--ok)';
      err.textContent = 'اتغيرت. استخدم الجديدة من المرة الجاية.';
      $('#pw0').value = ''; $('#pw1').value = ''; $('#pw2').value = '';
    } catch (e) { err.textContent = e.message || 'تعذّر التغيير'; }
    $('#pwgo').disabled = false; $('#pwgo').textContent = 'تغيير كلمة المرور';
  };
  const inst = $('#pinst');
  if (inst) inst.onclick = () => installApp();
}

async function unpairMe() {
  if (!confirm('تسجيل الخروج من التطبيق على الموبايل ده؟')) return;
  try { if (hasLocal()) await api('unpair', {}); } catch (e) {}
  T = ''; saveSession(null);
  try { localStorage.removeItem('otoken'); } catch (e) {}
  loginScreen('خرجت من الحساب.');
}

// ─── التثبيت على الشاشة الرئيسية ─────────────────────────────────────────
// أندرويد/كروم بيدينا حدث قبل التثبيت فنقدر نطلبه بزرار. آيفون مابيديش،
// فبنوري الخطوات (مشاركة ← إضافة إلى الشاشة الرئيسية).
const HIDE_INSTALL = 'oinstallhide';
let installEvt = null;
const isStandalone = () => {
  try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch (e) { return false; }
};
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent || '') && !window.MSStream;
function installHidden() {
  try {
    const at = Number(localStorage.getItem(HIDE_INSTALL) || 0);
    return at && Date.now() - at < 3 * 24 * 3600 * 1000;
  } catch (e) { return false; }
}
function hideInstall() { try { localStorage.setItem(HIDE_INSTALL, String(Date.now())); } catch (e) {} }
async function installApp() {
  if (isStandalone()) return;
  if (installEvt && installEvt.prompt) {
    try {
      installEvt.prompt();
      const r = await installEvt.userChoice;
      if (r && r.outcome === 'accepted') hideInstall();
    } catch (e) {}
    installEvt = null;
    return;
  }
  const steps = isIOS()
    ? 'من سفاري: زرار المشاركة ⬆️ ← «إضافة إلى الشاشة الرئيسية» ← إضافة.'
    : 'من قائمة المتصفح (⋮) ← «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
  app.innerHTML = `${topbar('تثبيت التطبيق')}
    <div class="detail-top"><button class="back" onclick="go('home')">‹ رجوع</button><h1 style="margin:0">تثبيت التطبيق</h1></div>
    <div class="card">
      <div class="kv"><span>الخطوات</span><b>${isIOS() ? 'سفاري على الآيفون' : 'كروم على أندرويد'}</b></div>
      <p style="font-size:14.5px;line-height:2;color:var(--ink-2);margin:10px 0 0">${esc(steps)}</p>
    </div>
    <div class="card"><p style="font-size:14.5px;line-height:2;color:var(--ink-2);margin:0">بعد التثبيت التطبيق بيفتح لوحده من غير شريط المتصفح، وبيبان على شاشة الموبايل زي أي تطبيق تاني.</p></div>
    <button class="btn" onclick="go('home')" style="margin-top:10px">تمام</button>
    ${tabs('home')}`;
}

// ─── صورة البروفايل: بتصغّر على الموبايل قبل الرفع ─────────────────────────
function pickAvatar(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 320;
        const c = document.createElement('canvas');
        c.width = size; c.height = size;
        const side = Math.min(img.width, img.height);
        c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => reject(new Error('الصورة مش مقروءة'));
      img.src = fr.result;
    };
    fr.onerror = () => reject(new Error('الصورة مش مقروءة'));
    fr.readAsDataURL(file);
  });
}

// ─── التشغيل ──────────────────────────────────────────────────────────────
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  if (state.view === 'home') home().catch(() => {});
});
window.addEventListener('appinstalled', () => { installEvt = null; hideInstall(); });

(function boot() {
  if (!(session && session.access)) return loginScreen();
  go('home');
  // تحديث هادي كل دقيقة وهو فاتح، وبيقف لما الموبايل يقفل الشاشة.
  let timer = null;
  const start = () => { if (timer) return; timer = setInterval(() => { if (document.visibilityState === 'visible' && T && ['home', 'orders', 'money'].includes(state.view)) refresh(); }, 60000); };
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refresh(); start(); } else stop(); });
  start();
})();

// تثبيت التطبيق على الشاشة الرئيسية: كاش للشل بس، والبيانات من السحابة دايماً.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('owner-sw.js').catch(() => {});
}

// كل الدوال اللي الـ HTML بينادي عليها
window.go = go; window.refresh = refresh; window.setMoneyDate = setMoneyDate; window.setRange = setRange; window.unpairMe = unpairMe;
window.installApp = installApp; window.hideInstall = hideInstall;
