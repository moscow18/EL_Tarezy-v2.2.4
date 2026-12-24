(function () {
  'use strict';
  var CFG = window.APP_CONFIG;
  var state = { token: null, view: 'orders', data: {} };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function store(key, value) {
    try { localStorage.setItem('eltarzy.' + key, JSON.stringify(value)); } catch (e) {}
  }
  function load(key) {
    try { return JSON.parse(localStorage.getItem('eltarzy.' + key) || 'null'); } catch (e) { return null; }
  }

  function rpc(fn, args) {
    return fetch(CFG.supabaseUrl + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.anonKey, Authorization: 'Bearer ' + CFG.anonKey },
      body: JSON.stringify(args || {})
    }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }

  function call(fn, args) {
    var a = Object.assign({}, args || {});
    if (fn !== 'cust_signup' && fn !== 'cust_login') a.p_token = state.token;
    return rpc(fn, a).then(function (res) {
      if (res && res.error === 'unauthorized') { signOut(); throw new Error('unauthorized'); }
      if (res && res.error) throw new Error(res.error);
      return res;
    });
  }

  var SKELETONS = { orders: 'orders-skeleton', notifications: 'notifications-skeleton',
    chat: 'chat-skeleton', points: 'points-skeleton' };
  function showSkel(view, on) {
    var id = SKELETONS[view]; if (!id) return;
    var el = $(id); if (el) el.hidden = !on;
    // the points screen has real markup that shows zeros before the data lands;
    // it stays out of the way until the numbers are real
    if (view === 'points' && $('points-body')) $('points-body').hidden = on;
  }

  var OFFLINE_TEXT = 'لا يوجد اتصال - بتشوف آخر بيانات متزامنة';
  function setOnline(on, text) {
    $('offline-bar').hidden = on;
    $('offline-bar').textContent = text || OFFLINE_TEXT;
  }

  function showAuth() {
    $('screen-auth').hidden = false;
    $('auth-tabs').hidden = false;
    $('auth-done').hidden = true;
    $('auth-form').hidden = false;
    $('screen-app').hidden = true;
  }
  function showApp() {
    $('screen-auth').hidden = true;
    $('screen-app').hidden = false;
  }

  // ── auth ────────────────────────────────────────────────────────────────
  var mode = 'login';
  $('tab-login').addEventListener('click', function () { setMode('login'); });
  $('tab-signup').addEventListener('click', function () { setMode('signup'); });
  function setMode(m) {
    $('auth-tabs').hidden = false;
    mode = m;
    $('tab-login').classList.toggle('active', m === 'login');
    $('tab-signup').classList.toggle('active', m === 'signup');
    $('name-field').hidden = m !== 'signup';
    $('auth-submit').textContent = m === 'login' ? 'دخول' : 'إنشاء حساب';
    $('auth-alt').hidden = m !== 'login';
    $('pass-hint').hidden = m !== 'signup';
    $('auth-pass').setAttribute('autocomplete', m === 'login' ? 'current-password' : 'new-password');
    authMessage('');
    fieldError('phone', '');
    fieldError('pass', '');
  }

  function authMessage(text) {
    var el = $('auth-msg');
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.remove('info');
  }

  // One error, under the field it belongs to. '' clears it.
  function fieldError(which, text) {
    var box = $('err-' + which);
    var input = $(which === 'phone' ? 'auth-phone' : 'auth-pass');
    var field = input.closest('.auth-field');
    if (!box) return;
    box.textContent = text || '';
    box.hidden = !text;
    if (field) field.classList.toggle('bad', !!text);
  }

  // Accepts what a phone actually types: +20, 20, spaces, dashes, or the bare
  // 10-digit number. Everything becomes the local 11-digit form the server expects.
  function normPhone(v) {
    var d = String(v || '').replace(/[^0-9]/g, '');
    if (d.indexOf('0020') === 0) d = d.slice(4);
    if (d.indexOf('20') === 0 && d.length > 11) d = '0' + d.slice(2);
    if (d.length === 10 && d.charAt(0) === '1') d = '0' + d;
    return d;
  }

  // The password rule is the server's own: under six characters it answers
  // "كلمة المرور قصيرة". It is shown before typing, never only after.
  var PASS_MIN = 6;

  function validate() {
    fieldError('phone', '');
    fieldError('pass', '');
    authMessage('');
    var phone = normPhone($('auth-phone').value);
    var pass = $('auth-pass').value;
    var firstBad = null;
    if (!phone) { fieldError('phone', 'اكتب رقم الموبايل'); firstBad = firstBad || 'auth-phone'; }
    else if (!/^01[0125][0-9]{8}$/.test(phone)) {
      fieldError('phone', 'رقم الموبايل لازم يكون 11 رقم ويبدأ بـ 01'); firstBad = firstBad || 'auth-phone';
    }
    if (!pass) { fieldError('pass', 'اكتب كلمة المرور'); firstBad = firstBad || 'auth-pass'; }
    else if (mode === 'signup' && pass.length < PASS_MIN) {
      fieldError('pass', 'كلمة المرور لازم تكون ٦ حروف أو أرقام على الأقل'); firstBad = firstBad || 'auth-pass';
    }
    if (firstBad) { $(firstBad).focus(); return null; }
    return { phone: phone, pass: pass, name: $('auth-name').value.trim() };
  }

  // The server answers in Arabic already; these two belong on a field.
  function serverError(msg) {
    if (msg === 'كلمة المرور قصيرة') { fieldError('pass', 'كلمة المرور لازم تكون ٦ حروف أو أرقام على الأقل'); $('auth-pass').focus(); return; }
    if (msg === 'رقم الموبايل غير صحيح') { fieldError('phone', 'رقم الموبايل لازم يكون 11 رقم ويبدأ بـ 01'); $('auth-phone').focus(); return; }
    authMessage(msg);
  }

  $('auth-eye').addEventListener('click', function () {
    var input = $('auth-pass');
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    this.textContent = show ? 'إخفاء' : 'إظهار';
    this.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
  });

  function showDone(phone) {
    $('auth-form').hidden = true;
    $('auth-tabs').hidden = true;
    $('auth-done-phone').textContent = phone;
    $('auth-done').hidden = false;
  }

  $('auth-done-btn').addEventListener('click', function () { start(); });

  $('auth-submit').addEventListener('click', function () {
    var v = validate();
    if (!v) return;
    var btn = $('auth-submit');
    btn.disabled = true;
    var fn = mode === 'login' ? 'cust_login' : 'cust_signup';
    var args = mode === 'login'
      ? { p_shop: CFG.shopId, p_phone: v.phone, p_password: v.pass }
      : { p_shop: CFG.shopId, p_name: v.name, p_phone: v.phone, p_password: v.pass };
    rpc(fn, args).then(function (res) {
      btn.disabled = false;
      if (!res || res.error) { serverError((res && res.error) || 'حصلت مشكلة، جرب تاني'); return; }
      state.token = res.token;
      store('token', res.token);
      if (mode === 'signup') { showDone(v.phone); return; }
      start();
    }).catch(function () { btn.disabled = false; authMessage('مفيش اتصال، جرب تاني'); });
  });

  function signOut() {
    state.token = null;
    store('token', null);
    state.data = {};
    showAuth();
  }

  // ── views ───────────────────────────────────────────────────────────────
  var titles = { orders: 'طلباتي', notifications: 'الإشعارات', chat: 'الشات', points: 'النقاط', profile: 'حسابي', shop: 'المحل' };
  Array.prototype.forEach.call(document.querySelectorAll('.tabbar-item'), function (btn) {
    btn.addEventListener('click', function () { setView(btn.getAttribute('data-view')); });
  });

  function setView(view) {
    state.view = view;
    Array.prototype.forEach.call(document.querySelectorAll('.tabbar-item'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === view);
    });
    ['orders', 'notifications', 'chat', 'points', 'profile', 'shop', 'detail'].forEach(function (v) {
      $('view-' + v).hidden = v !== view;
    });
    $('tabbar').hidden = view === 'detail' || view === 'shop';
    // only the screen you are looking at keeps its skeleton
    Object.keys(SKELETONS).forEach(function (v) { if (v !== view) showSkel(v, false); });
    window.scrollTo(0, 0);
    refresh();
  }

  var MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
  // يوم الشات: النهاردة / إمبارح / التاريخ — counted in Cairo days, the same
  // days the rest of the app prints.
  function dayLabel(day) {
    var today = cairoParts(new Date().toISOString());
    var t = today ? today.key : new Date().toISOString().slice(0, 10);
    var yParts = cairoParts(new Date(Date.now() - 86400000).toISOString());
    var y = yParts ? yParts.key : '';
    var dk = cairoParts(day);
    var d = dk ? dk.key : String(day || '').slice(0, 10);
    if (d === t) return 'النهاردة';
    if (d === y) return 'إمبارح';
    return fmtDate(day);
  }
  // Every time the customer app shows comes from the cloud as UTC. It used to be
  // printed raw, so a receipt stamped 20:20 UTC read 8:20 م in Cairo instead of
  // 10:20 م, and anything after midnight showed the day before. One converter,
  // used by every screen: the shop's day is Cairo's day.
  var CAIRO = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  function cairoParts(v) {
    if (!v) return null;
    var s = String(v).trim();
    // A bare date is already the shop's own day; converting it would move it.
    if (!/[T ]\d{1,2}:\d{2}/.test(s)) {
      var p = s.slice(0, 10).split('-');
      if (p.length !== 3) return null;
      return { d: Number(p[2]), mo: Number(p[1]), h: null, mi: null, key: s.slice(0, 10) };
    }
    var iso = s.replace(' ', 'T');
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(iso)) iso += 'Z'; // the shop writes UTC without a zone
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    var out = {};
    CAIRO.formatToParts(d).forEach(function (x) { if (x.type !== 'literal') out[x.type] = x.value; });
    var day = Number(out.day), mo = Number(out.month), h = Number(out.hour) % 24;
    return {
      d: day, mo: mo, h: h, mi: Number(out.minute),
      key: out.year + '-' + out.month + '-' + out.day
    };
  }
  function fmtDate(v) {
    if (!v) return '';
    var c = cairoParts(v);
    if (!c) return String(v);
    return c.d + ' ' + MONTHS[c.mo - 1];
  }
  function fmtWhen(v) {
    var c = cairoParts(v);
    if (!c) return '';
    var date = c.d + ' ' + MONTHS[c.mo - 1];
    if (c.h === null) return date;
    var h12 = c.h % 12 || 12;
    return date + ' · ' + h12 + ':' + (c.mi < 10 ? '0' : '') + c.mi + ' ' + (c.h >= 12 ? 'م' : 'ص');
  }
  function fmtMoney(v) {
    var n = Math.round(Number(v || 0) * 100) / 100;
    return n.toLocaleString('en-US') + ' ج.م';
  }
  // The order's journey, in the shop's own words. Add a stage here (with its
  // timestamp field) and both screens follow: the card shows the short label,
  // the detail screen shows what happens in it.
  var STAGES = [
    { key: 'new',   short: 'استلام',      label: 'استلام الطلب',   hint: 'استلمنا طلبك وسجّلناه باسمك',      field: 'invoice_date' },
    { key: 'work',  short: 'تحت الشغل',  label: 'تحت الشغل',     hint: 'الترزي شغال على القطع',            field: 'work_at' },
    { key: 'ready', short: 'جاهز',       label: 'جاهز للاستلام', hint: 'الطلب جاهز، تقدر تستلمه من المحل', field: 'ready_at' },
    { key: 'done',  short: 'تم التسليم', label: 'تم التسليم',    hint: 'استلمت الطلب. شكرًا ليك',          field: 'delivered_at' }
  ];
  // The shop's own status words, not ours. 'في انتظار الاستلام' is the shop
  // saying the order is ready and waiting for the customer, so it belongs with
  // 'جاهز للاستلام'; before this the tracker sat on the first step while the
  // headline said waiting for pickup.
  function stageIndex(o) {
    var st = String(o.status || '');
    if (/مرتجع|ملغي|ملغى/.test(st)) return 0;
    if (st.indexOf('تسليم') >= 0 || st.indexOf('مستلم') >= 0) return 3;
    if (st.indexOf('جاهز') >= 0 || st.indexOf('انتظار الاستلام') >= 0 || st.indexOf('وصل') >= 0) return 2;
    if (st.indexOf('شغل') >= 0 || st.indexOf('تنفيذ') >= 0 || st.indexOf('خياط') >= 0 || st.indexOf('قص') >= 0) return 1;
    return 0;
  }
  // What the headline says is the stage, never the shop's raw wording, so the
  // big line and the tracker can never disagree.
  function headlineFor(o) {
    if (isReturned(o)) return String(o.status || 'مرتجع');
    return STAGES[stageIndex(o)].label;
  }
  // The one place that decides what the track shows. Both screens read this,
  // so a stage can never be filled on one and "لسه" on the other.
  // A stage is reached when the invoice has moved to it or past it. Its date is
  // printed only if the database actually holds one; a reached stage with no
  // timestamp stays blank rather than pretending.
  // الفاتورة المرتجعة مش في مسار الشغل، فمنعرضهاش كأنها لسه في الأول
  function isReturned(o) {
    return /مرتجع|ملغي|ملغى/.test(String((o && o.status) || ''));
  }

  function stagesFor(o) {
    var at = stageIndex(o);
    return STAGES.map(function (st, i) {
      var reached = i <= at;
      var raw = '';
      if (reached) {
        raw = st.field ? (o[st.field] || '') : '';
        if (!raw && st.key === 'new') raw = o.invoice_date || '';
      }
      return {
        key: st.key, short: st.short, label: st.label, hint: st.hint,
        state: i < at ? 'done' : (i === at ? 'current' : 'pending'),
        reached: reached,
        when: raw ? fmtWhen(raw) : '',
        whenShort: raw ? fmtDate(raw) : ''
      };
    });
  }

  function moneyRow(total, due) {
    var paid = Math.max(0, total - due);
    return '<div class="money">' +
      '<div class="money-cell"><span class="money-label">الإجمالي</span><span class="money-value">' + fmtMoney(total) + '</span></div>' +
      '<div class="money-cell"><span class="money-label">المدفوع</span><span class="money-value">' + fmtMoney(paid) + '</span></div>' +
      '<div class="money-cell' + (due > 0 ? ' due' : '') + '"><span class="money-label">المتبقي</span><span class="money-value">' + fmtMoney(due) + '</span></div>' +
      '</div>';
  }
  function piecesInline(items) {
    return (items || []).map(function (it) {
      return esc(it.service_name) + (Number(it.quantity) > 1 ? ' × ' + esc(it.quantity) : '');
    }).join(' · ');
  }

  function piecesList(items) {
    return (items || []).map(function (it) {
      return '<div class="piece"><span>' + esc(it.service_name) + '</span><span class="piece-qty">× ' + esc(it.quantity) + '</span></div>';
    }).join('');
  }

  function isExpress(o) {
    return Number((o && o.express_percent) || 0) > 0;
  }

  function renderOrders(rows) {
    rows = (rows || []).slice().sort(function (a, b) {
      var d = String(b.invoice_date || '').localeCompare(String(a.invoice_date || ''));
      if (d) return d;
      return String(b.invoice_number || '').localeCompare(String(a.invoice_number || ''));
    });
    state.data.orders = rows;
    $('orders-skeleton').hidden = true;
    // An account waiting for its receipt is not an empty account: it must not be
    // told it has no orders while the link card is the thing on screen.
    var waitingLink = !!(state.data.me && state.data.me.pending_link);
    $('orders-empty').hidden = rows.length > 0 || waitingLink;
    $('orders-count').textContent = rows.length ? rows.length + (rows.length === 1 ? ' طلب' : ' طلبات') : '';
    var heroOrder = renderHero(rows);
    var rest = rows.filter(function (o) { return o !== heroOrder; });
    $('orders-count').textContent = rest.length ? rest.length + (rest.length === 1 ? ' طلب' : ' طلبات') : '';
    $('orders-list').innerHTML = rest.map(function (o, idx) {
      var stages = stagesFor(o);
      var steps = stages.map(function (st) {
        return '<div class="track-step ' + st.state + '"><span class="track-dot"></span>' +
          '<span class="track-label">' + esc(st.short) + '</span>' +
          (st.whenShort ? '<span class="track-when">' + esc(st.whenShort) + '</span>' : '') + '</div>';
      }).join('');
      var now = stages[stageIndex(o)];
      var at = stageIndex(o);
      var pct = Math.round(((at + 1) / STAGES.length) * 100);
      var due = Number(o.remaining || 0);
      var expBadge = isExpress(o) ? ' <span class="exp-badge">⚡ EXPRESS</span>' : '';
      return '<div class="orow' + (isExpress(o) ? ' orow-express' : '') + '" data-idx="' + idx + '">' +
        '<div class="orow-top"><span class="orow-no">' + esc(o.invoice_number) + expBadge + '</span>' +
        '<span class="orow-date">' + esc(fmtDate(o.invoice_date)) + '</span></div>' +
        '<div class="orow-mid"><span class="orow-status">' + esc(o.status || now.label) + '</span>' +
        (due > 0 ? '<span class="orow-due">' + esc(fmtMoney(due)) + '</span>' : '') + '</div>' +
        '<div class="orow-meta">' + piecesInline(o.items) + '</div>' +
        (isReturned(o) ? '' : '<div class="orow-bar"><i class="' + (at >= STAGES.length - 1 ? 'done' : '') + '" style="width:' + pct + '%"></i></div>') +
        '</div>';
    }).join('');
    Array.prototype.forEach.call($('orders-list').querySelectorAll('.orow'), function (el) {
      el.addEventListener('click', function () { openDetail(rest[Number(el.getAttribute('data-idx'))]); });
    });
    renderMaintenance(rows);
  }

  // ── تذكير الصيانة ─────────────────────────────────────────────────────────
  // الفترة بتتحسب من آخر طلب اتسلّم: بعد ٩٠ يوم بيظهر تذكير واحد في الرئيسية،
  // والزرار بيفتح الشات وبيحط الجملة في خانة الكتابة (العميل يبعتها بنفسه).
  var MAINTENANCE_DAYS = 90;
  function daysSince(v) {
    if (!v) return -1;
    var t = Date.parse(v);
    if (isNaN(t)) return -1;
    return Math.floor((Date.now() - t) / 86400000);
  }
  function renderMaintenance(rows) {
    var card = $('maintenance-card');
    if (!card) return;
    var last = null, lastDays = -1;
    (rows || []).forEach(function (o) {
      if (!o.delivered_at) return;
      var d = daysSince(o.delivered_at);
      if (d >= 0 && (lastDays < 0 || d < lastDays)) { lastDays = d; last = o; }
    });
    var active = (rows || []).some(function (o) { return !isReturned(o) && stageIndex(o) < STAGES.length - 1; });
    if (!last || active || lastDays < MAINTENANCE_DAYS) { card.hidden = true; return; }
    var months = Math.floor(lastDays / 30);
    var when = months >= 2 ? 'بقالك ' + months + ' شهور' : 'بقالك ' + lastDays + ' يوم';
    card.innerHTML = '<div class="maint-title">حان وقت الصيانة</div>' +
      '<div class="maint-note">' + when + ' من آخر طلب (' + esc(last.invoice_number) + '). ' +
      'لو محتاج تعديل أو ترميم، ابعتلنا.</div>' +
      '<button class="btn" id="maint-ask" type="button">احجز صيانة</button>';
    card.hidden = false;
    var btn = $('maint-ask');
    if (btn) {
      btn.addEventListener('click', function () {
        setView('chat');
        var box = $('chat-text');
        if (box) { box.value = 'عايز أحجز صيانة'; box.focus(); }
      });
    }
  }

  // الرئيسية بتعرض الطلب اللي بيتحرك دلوقتي: أول طلب لسه مااتسلّمش، الأحدث
  // الأول. لو مفيش طلب شغال، بتعرض آخر طلب مع زرار «طلب جديد».
  // الحالة اللي بتتحسب هي اللي شريط المراحل بيرسمها، فالكتابة والنقط
  // مايقدروش يختلفوا.
  function renderHero(rows) {
    var hero = $('orders-hero');
    var sorted = (rows || []).slice().sort(function (a, b) {
      var d = String(b.invoice_date || '').localeCompare(String(a.invoice_date || ''));
      if (d) return d;
      return String(b.invoice_number || '').localeCompare(String(a.invoice_number || ''));
    });
    var active = null;
    for (var i = 0; i < sorted.length; i++) {
      if (!isReturned(sorted[i]) && stageIndex(sorted[i]) < STAGES.length - 1) { active = sorted[i]; break; }
    }
    var o = active || sorted[0];
    if (!o) { hero.hidden = true; return null; }
    var stages = stagesFor(o);
    var at = stageIndex(o);
    var due = Number(o.remaining || 0);

    $('hero-eyebrow').textContent = active ? 'طلبك الحالي' : 'آخر طلب';
    $('hero-no').textContent = o.invoice_number || '';
    $('hero-status').innerHTML = esc(headlineFor(o)) + (isExpress(o) ? ' <span class="exp-badge exp-badge-hero">⚡ EXPRESS</span>' : '');

    // شريط المراحل: نسبة الامتلاء من أول مرحلة لآخر مرحلة، مش من عدد النقط
    var pct = stages.length > 1 ? at / (stages.length - 1) : 0;
    $('hero-rail').innerHTML = '<div class="rail" style="--p:' + pct.toFixed(3) + '">' +
      '<span class="rail-track"></span><span class="rail-fill"></span>' +
      stages.map(function (st) {
        return '<div class="rstep ' + st.state + '"><span class="rdot"></span>' +
          '<span class="rlabel">' + esc(st.short) + '</span></div>';
      }).join('') + '</div>';

    // آخر تحديث + الخطوة الجاية + المتبقي. مفيش «وقت متوقع» في بيانات المحل،
    // فمابنخترعش موعد: بنقول اللي حصل واللي جاي.
    var lastWhen = '';
    for (var k = at; k >= 0; k--) { if (stages[k].when) { lastWhen = stages[k].when; break; } }
    var bits = [];
    if (lastWhen) bits.push('آخر تحديث ' + lastWhen);
    var tail = [];
    if (!isReturned(o) && stages[at + 1]) tail.push('الخطوة الجاية: ' + stages[at + 1].label);
    if (due > 0) tail.push('المتبقي ' + fmtMoney(due));
    if (tail.length) bits.push(tail.join(' · '));
    $('hero-meta').innerHTML = bits.map(function (b) { return '<span>' + esc(b) + '</span>'; }).join('');

    var cta = $('hero-cta');
    if (active) {
      cta.textContent = 'شوف الطلب';
      cta.onclick = function () { openDetail(o); };
    } else {
      cta.textContent = 'طلب جديد';
      cta.onclick = function () { setView('chat'); };
    }
    hero.hidden = false;
    renderTiles(o);
    return o;
  }

  // القطع اللي في الطلب الحالي، كل واحدة مربع باسمها. النظام مافيهوش صور
  // للخدمات، فالمربع بيحمل أيقونة حقيقية للقطعة نفسها، مش أول حرف من اسمها.
  // كل أيقونة خط واحد بلون النص، فبتطلع مسطحة على الفاتح والغامق.
  function normName(s) {
    return String(s || '').toLowerCase()
      .replace(/[\u064B-\u0652]/g, '')
      .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  }
  var ICONS = {
    buttons: '<circle cx="12" cy="12" r="7.4"/><circle cx="10.2" cy="12" r=".95"/><circle cx="13.8" cy="12" r=".95"/>',
    zipper: '<path d="M12 4v11"/><path d="M9.4 6h1.4M13.2 6h1.4M9.4 9h1.4M13.2 9h1.4M9.4 12h1.4M13.2 12h1.4"/><rect x="10.2" y="15" width="3.6" height="4.4" rx="1"/>',
    scissors: '<circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="18" r="2.2"/><path d="M8.6 16.4 17 5M15.4 16.4 7 5"/>',
    takein: '<path d="M4 12h4M16 12h4M12 4v4M12 16v4"/><path d="m9.5 9.5 2.5 2.5-2.5 2.5M14.5 9.5 12 12l2.5 2.5"/>',
    iron: '<path d="M4 16h16"/><path d="M5 16c0-4.4 3.1-7 7.4-7H19l-1.6 3.4H8.6L7 16"/><path d="M9.6 6.2c.6-.9 1.6-1.4 2.7-1.4"/>',
    clean: '<path d="M12 4c3 4 5 6.3 5 9a5 5 0 0 1-10 0c0-2.7 2-5 5-9Z"/><path d="M9.4 14.2c.4 1.2 1.3 1.9 2.6 1.9"/>',
    curtain: '<path d="M4 5h16M7 5v14M17 5v14"/><path d="M7 5c0 4 2.6 5.6 2.6 9.4V19M17 5c0 4-2.6 5.6-2.6 9.4V19"/>',
    dress: '<path d="M9 4h6l-1 3 4 13H6l4-13-1-3Z"/><path d="M10 11h4"/>',
    shirt: '<path d="M8.5 4 4.5 6.5 6 10.5l2-1V20h8v-10.5l2 1 1.5-4L15.5 4a3.5 3.5 0 0 1-7 0Z"/>',
    trousers: '<path d="M7 4h10l1.4 16h-4.2L12 11l-2.2 9H5.6L7 4Z"/><path d="M7 7h10"/>',
    jacket: '<path d="M9 4 5 6v14h5l2-9 2 9h5V6l-4-2"/><path d="M12 4v5M10.4 9h3.2"/>',
    needle: '<path d="M19 5 8.5 15.5"/><path d="M8.5 15.5a2.6 2.6 0 1 1-3.6-3.6L7 10"/><circle cx="6.9" cy="13.7" r=".9"/>'
  };
  var ICON_RULES = [
    [/زرار|عراوي|كباسين|كبسون/, 'buttons'],
    [/سوست|سست|سحاب|zip/, 'zipper'],
    [/تقصير|ثني|قص|اكمام|شورت/, 'scissors'],
    [/تضييق|توسيع|فك|تجسيم|خصر|وسط/, 'takein'],
    [/كي|مكواه|بخار/, 'iron'],
    [/تنظيف|دراي|غسيل|بقع/, 'clean'],
    [/ستاره|ستائر/, 'curtain'],
    [/فستان|سواريه|دريس/, 'dress'],
    [/قميص|قمصان/, 'shirt'],
    [/بنطلون|بناطيل|جينز|رجل/, 'trousers'],
    [/جاكيت|بلوفر|بدله|بليزر|سويت/, 'jacket']
  ];
  function iconFor(name) {
    var n = normName(name);
    for (var i = 0; i < ICON_RULES.length; i++) {
      if (ICON_RULES[i][0].test(n)) return ICONS[ICON_RULES[i][1]];
    }
    return ICONS.needle;
  }
  function svgIcon(paths) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
      'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
  }

  function renderTiles(o) {
    var wrap = $('orders-tiles-wrap'), box = $('orders-tiles');
    var items = (o && o.items) || [];
    if (!items.length) { wrap.hidden = true; return; }
    box.innerHTML = items.slice(0, 6).map(function (it) {
      var name = String(it.service_name || '');
      var qty = Number(it.quantity) > 1 ? ' × ' + it.quantity : '';
      return '<div class="tile"><div class="tile-face">' + svgIcon(iconFor(name)) + '</div>' +
        '<div class="tile-label">' + esc(name) + qty + '</div></div>';
    }).join('');
    wrap.hidden = false;
  }

  // ── تقييم بعد التسليم ─────────────────────────────────────────────────────
  // التقييم بيظهر على الطلب اللي اتسلّم بس، وتقييم واحد لكل فاتورة يتعدّل.
  function ratingOf(invoiceId) {
    var all = state.data.ratings || load('ratings') || [];
    for (var i = 0; i < all.length; i++) { if (all[i].invoice_id === invoiceId) return all[i]; }
    return null;
  }
  function starsRow(value, interactive) {
    var out = '';
    for (var i = 1; i <= 5; i++) {
      out += '<button class="star' + (i <= value ? ' on' : '') + '" type="button" data-star="' + i + '"' +
        (interactive ? '' : ' disabled') + ' aria-label="' + i + ' من ٥">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4l2.6 5.6 6.1.8-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.8l6.1-.8z" ' +
        (i <= value ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"') +
        '/></svg></button>';
    }
    return out;
  }
  function ratingCardHTML(o) {
    if (!o || !o.delivered_at || isReturned(o)) return '';
    var mine = ratingOf(o.id);
    if (mine) {
      return '<div class="card rate-card" id="rate-card">' +
        '<div class="rate-title">تقييمك للخدمة</div>' +
        '<div class="rate-stars rate-stars-static">' + starsRow(Number(mine.stars), false) + '</div>' +
        (mine.note ? '<div class="rate-note">' + esc(mine.note) + '</div>' : '') +
        '<button class="rate-edit" id="rate-edit" type="button">غيّر التقييم</button>' +
        '</div>';
    }
    return '<div class="card rate-card" id="rate-card">' +
      '<div class="rate-title">قيّم الخدمة</div>' +
      '<div class="rate-hint">إيه رأيك في الشغل؟ تقييمك بيوصل للمحل.</div>' +
      '<div class="rate-stars" id="rate-stars">' + starsRow(0, true) + '</div>' +
      '<textarea class="rate-text" id="rate-text" rows="2" placeholder="كلمة (اختياري)"></textarea>' +
      '<button class="btn" id="rate-send" type="button">إرسال التقييم</button>' +
      '<div class="rate-msg" id="rate-msg" hidden></div>' +
      '</div>';
  }
  function wireRating(o) {
    var card = $('rate-card');
    if (!card) return;
    var chosen = 0;
    var stars = $('rate-stars');
    if (stars) {
      Array.prototype.forEach.call(stars.querySelectorAll('.star'), function (b) {
        b.addEventListener('click', function () {
          chosen = Number(b.getAttribute('data-star'));
          Array.prototype.forEach.call(stars.querySelectorAll('.star'), function (x, i) {
            var on = i < chosen;
            x.classList.toggle('on', on);
            var path = x.querySelector('path');
            if (path) {
              path.setAttribute('fill', on ? 'currentColor' : 'none');
              if (!on) { path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.6'); }
            }
          });
        });
      });
    }
    var send = $('rate-send');
    if (send) {
      send.addEventListener('click', function () {
        var msg = $('rate-msg');
        if (!chosen) {
          if (msg) { msg.hidden = false; msg.textContent = 'اختار من نجمة لخمس نجوم الأول'; }
          return;
        }
        send.disabled = true;
        var note = ($('rate-text') && $('rate-text').value) || null;
        call('cust_rate', { p_invoice: o.id, p_stars: chosen, p_note: note }).then(function () {
          var all = (state.data.ratings || []).filter(function (r) { return r.invoice_id !== o.id; });
          all.unshift({ invoice_id: o.id, stars: chosen, note: note || '' });
          state.data.ratings = all; store('ratings', all);
          openDetail(o, true);
        }).catch(function (e) {
          send.disabled = false;
          if (msg) { msg.hidden = false; msg.textContent = (e && e.message) || 'حصلت مشكلة، جرب تاني'; }
        });
      });
    }
    var edit = $('rate-edit');
    if (edit) {
      edit.addEventListener('click', function () {
        var all = (state.data.ratings || []).filter(function (r) { return r.invoice_id !== o.id; });
        state.data.ratings = all; store('ratings', all);
        openDetail(o, true);
      });
    }
  }

  function openDetail(o, fromRefresh) {
    if (!o) return;
    state.detailId = o.id;
    var at = stageIndex(o);
    var stages = stagesFor(o);
    var timeline = stages.map(function (st, i) {
      var last = i === stages.length - 1;
      return '<div class="tl-row ' + st.state + '">' +
        '<div class="tl-rail"><span class="tl-dot"></span>' + (last ? '' : '<span class="tl-line"></span>') + '</div>' +
        '<div class="tl-body"><div class="tl-label">' + esc(st.label) + '</div>' +
        (i === at ? '<div class="tl-hint">' + esc(st.hint) + '</div>' : '') +
        (st.reached ? (st.when ? '<div class="tl-when">' + esc(st.when) + '</div>' : '') : '<div class="tl-when">لسه</div>') +
        '</div></div>';
    }).join('');
    var total = Number(o.net_total || 0), due = Number(o.remaining || 0);
    var atWhen = stages[at].when;
    // while a request is waiting for the shop, asking again does nothing useful
    var expressWaiting = !!(o.express_requested_at && !o.express_declined_at);
    var canAskExpress = !isReturned(o) && !isExpress(o) && !expressWaiting && at < 2;
    $('view-detail').innerHTML =
      '<div class="dhero">' +
        '<div class="dhero-top"><button class="back" id="detail-back" type="button">' +
          '<svg class="chev" width="9" height="15" viewBox="0 0 9 15" aria-hidden="true"><path d="M1.5 1.5 7.5 7.5 1.5 13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> طلباتي</button>' +
          '<span class="dhero-no">' + esc(o.invoice_number) + '</span></div>' +
        '<div class="dhero-status">' + esc(headlineFor(o)) + (isExpress(o) ? ' <span class="exp-badge exp-badge-hero">⚡ EXPRESS مستعجل</span>' : '') + '</div>' +
        '<div class="dhero-sub">' + esc(atWhen ? 'آخر تحديث ' + atWhen : STAGES[at].hint) + '</div>' +
        (due > 0 ? '<div class="dhero-due">المتبقي ' + fmtMoney(due) + '</div>' : '') +
      '</div>' +
      (isReturned(o) ? '' : '<div class="card detail-card"><div class="timeline">' + timeline + '</div></div>') +
      payCard(o) +
      '<div class="card detail-card">' + piecesList(o.items) + moneyRow(total, due) +
        (o.tailor_name ? '<div class="detail-meta"><span>الترزي</span><span>' + esc(o.tailor_name) + '</span></div>' : '') +
      '</div>' +
      ratingCardHTML(o) +
      expressStateHTML(o) +
      '<div class="detail-actions">' +
        (canAskExpress ? '<button class="btn exp-action-btn" id="detail-express" type="button">⚡ طلب تحويل لإكسبريس (مستعجل)</button>' : '') +
        '<button class="btn secondary" id="detail-chat" type="button">كلّم المحل</button>' +
      '</div>';
    // A re-render from refresh() is already on the detail screen; switching to it
    // again would call refresh() and come straight back here.
    if (!fromRefresh) setView('detail');
    $('detail-back').addEventListener('click', function () { setView('orders'); });
    $('detail-chat').addEventListener('click', function () { setView('chat'); });
    if ($('detail-paid')) {
      var selectedPayMethod = '';
      var methodOpts = $('view-detail').querySelectorAll('.pay-opt');
      var paidBtn = $('detail-paid');
      var pickMethod = function (m) {
        selectedPayMethod = m;
        methodOpts.forEach(function (el) { el.classList.toggle('selected', el.dataset.method === m); });
        if (paidBtn) {
          paidBtn.disabled = false;
          paidBtn.textContent = m === 'wallet'
            ? 'دفعت عن طريق فودافون كاش'
            : (m === 'instapay' ? 'دفعت عن طريق إنستا باي' : 'دفعت');
        }
        var pm = $('pay-msg');
        if (pm) { pm.hidden = true; pm.textContent = ''; }
      };
      methodOpts.forEach(function (el) {
        el.addEventListener('click', function () { pickMethod(el.dataset.method); });
      });
      if (methodOpts.length === 1) {
        pickMethod(methodOpts[0].dataset.method);
      }
      paidBtn.addEventListener('click', function () {
        var m = $('pay-msg');
        if (!selectedPayMethod) {
          if (m) { m.hidden = false; m.textContent = 'اختر طريقة الدفع أولاً (فودافون كاش أو إنستا باي)'; }
          return;
        }
        paidBtn.disabled = true;
        call('cust_pay_claim', { p_invoice: o.id, p_method: selectedPayMethod }).then(function () {
          refresh();
        }).catch(function (e) {
          paidBtn.disabled = false;
          if (m) { m.hidden = false; m.textContent = (e && e.message) || 'حصلت مشكلة، جرب تاني'; }
        });
      });
    }
    wireRating(o);
    if ($('detail-express')) {
      $('detail-express').addEventListener('click', function () {
        var btn = $('detail-express');
        btn.disabled = true;
        call('cust_express_request', { p_invoice: o.id, p_note: null }).then(function () {
          refresh();
        }).catch(function (e) {
          btn.disabled = false;
          var m = $('exp-msg');
          if (m) { m.hidden = false; m.textContent = (e && e.message) || 'حصلت مشكلة، جرب تاني'; }
        });
      });
    }
  }

  // ── what happened to the express request ─────────────────────────────────
  // The shop answers: waiting, confirmed with its premium, or refused. The words
  // come from the request's own timestamps, never from a guess.
  function expressStateHTML(o) {
    var pct = Number(o.express_percent || 0);
    if (o.express_confirmed_at && pct > 0) {
      return '<div class="card detail-card pay-card"><div class="pay-head pay-ok">تم تأكيد الإكسبريس</div>' +
        '<div class="pay-note">المحل وافق على استلام الطلب مستعجل بزيادة ' + pct + '٪ على الفاتورة.</div></div>';
    }
    if (o.express_requested_at && !o.express_declined_at) {
      return '<div class="card detail-card pay-card"><div class="pay-head">طلب الإكسبريس في انتظار موافقة المحل</div>' +
        '<div class="pay-note">المحل هيرد على طلبك، وهتلاقي الرد هنا وفي الإشعارات.</div>' +
        '<div class="pay-note" id="exp-msg" hidden></div></div>';
    }
    if (o.express_declined_at) {
      return '<div class="card detail-card pay-card"><div class="pay-head">المحل رفض طلب الإكسبريس</div>' +
        '<div class="pay-note">الطلب ماشي في موعده العادي. لو عايز تحاول تاني، اضغط الزرار تحت.</div>' +
        '<div class="pay-note" id="exp-msg" hidden></div></div>';
    }
    return '<div class="pay-note" id="exp-msg" hidden></div>';
  }

  // ── the express payment step ──────────────────────────────────────────────
  // The amount shown is the order's own total, premium included, and the address
  // comes from the shop's setting through cust_me. Nothing here decides that
  // money arrived: the customer says they paid, the shop confirms it.
  function payCard(o) {
    var shop = (state.data.me && state.data.me.shop) || {};
    var ipa = shop.instapay_ipa || '';
    var wallet = shop.wallet_number || '01065765552';
    var walletName = shop.wallet_name || 'محمود محمد خليل';
    var st = String(o.pay_state || 'none');
    if (st === 'waiting') {
      var mLbl = o.pay_method === 'wallet' ? 'فودافون كاش' : 'إنستا باي';
      return '<div class="card detail-card pay-card"><div class="pay-head">في انتظار تأكيد الدفع (' + mLbl + ')</div>' +
        '<div class="pay-note">المحل هيراجع التحويل ويأكد الاستلام. لو حوّلت بالفعل، استنى شوية ومفيش حاجة تانية تعملها.</div></div>';
    }
    if (st === 'paid') {
      var paidAmount = Math.max(0, Number(o.net_total || 0) - Number(o.remaining || 0));
      var way = o.pay_method === 'wallet' ? 'فودافون كاش' : (o.pay_method === 'instapay' ? 'إنستا باي' : '');
      return '<div class="card detail-card pay-card">' +
        '<div class="pay-head pay-ok">تم استلام الدفع</div>' +
        '<div class="receipt">' +
          '<div class="receipt-row"><span>الفاتورة</span><span dir="ltr">' + esc(o.invoice_number || '') + '</span></div>' +
          '<div class="receipt-row"><span>المبلغ</span><span>' + fmtMoney(paidAmount) + '</span></div>' +
          (way ? '<div class="receipt-row"><span>الطريقة</span><span>' + esc(way) + '</span></div>' : '') +
          '<div class="receipt-row"><span>الحالة</span><span>مؤكد من المحل</span></div>' +
        '</div></div>';
    }
    // رقم محفظة ناقص رقم = تحويل في المكان الغلط؛ بنخفيه بدل ما نعرضه
    if (wallet && !/^01\d{9}$/.test(String(wallet).replace(/\s/g, ''))) wallet = '';
    if (!ipa && !wallet) return '';
    var due = Number(o.remaining || 0);
    if (due <= 0) return '';
    var rejectBox = '';
    if (st === 'rejected') {
      rejectBox = '<div class="pay-reject-box"><b>تم رفض تأكيد الدفع السابق</b>' +
        (o.pay_reject_reason ? '<div>السبب: ' + esc(o.pay_reject_reason) + '</div>' : '') +
        '</div>';
    }
    var opts = [];
    if (ipa) {
      opts.push(
        '<button type="button" class="pay-opt" data-method="instapay">' +
          '<div class="pay-opt-top"><span class="pay-opt-name"><img class="pay-method-logo" src="instapay-mark.png" alt="InstaPay">إنستا باي</span><span class="pay-radio"></span></div>' +
          '<div class="pay-opt-val" dir="ltr">' + esc(ipa) + '</div>' +
        '</button>'
      );
    }
    if (wallet) {
      opts.push(
        '<button type="button" class="pay-opt" data-method="wallet">' +
          '<div class="pay-opt-top"><span class="pay-opt-name"><img class="pay-method-logo" src="vodafone-mark.jpg" alt="Vodafone Cash" style="border-radius:4px;">فودافون كاش</span><span class="pay-radio"></span></div>' +
          '<div class="pay-opt-val" dir="ltr">' + esc(wallet) + '</div>' +
          '<div class="pay-opt-holder">باسم: ' + esc(walletName) + '</div>' +
        '</button>'
      );
    }
    var both = opts.length > 1;
    return '<div class="card detail-card pay-card">' +
      rejectBox +
      '<div class="pay-head">ادفع المتبقي: ' + fmtMoney(due) + '</div>' +
      '<div class="pay-note">' + (both ? 'اختر الطريقة اللي هتحوّل بيها (إنستا باي أو فودافون كاش)، وبعد التحويل اضغط دفعت.' : 'حوّل المبلغ على العنوان ده، وبعدين اضغط دفعت. المحل هو اللي بيأكد الاستلام.') + '</div>' +
      '<div class="pay-opts">' + opts.join('') + '</div>' +
      '<button class="btn" id="detail-paid" type="button"' + (both ? ' disabled' : '') + '>' + (both ? 'اختر طريقة الدفع أولاً' : 'دفعت') + '</button>' +
      '<div class="pay-note" id="pay-msg" hidden></div>' +
      '</div>';
  }

  // أرقام الفواتير لاتينية وسط كلام عربي: نخليها كتلة واحدة ما تتقسمش على سطرين
  function escNum(t) {
    return esc(t).replace(/([A-Za-z]{2,4}-\d{4}-\d{4})/g, '<span dir="ltr" class="num">$1</span>');
  }

  // ── إشعارات الموبايل (Web Push) ───────────────────────────────────────────
  var VAPID_PUBLIC = (window.APP_CONFIG && window.APP_CONFIG.vapidPublicKey) || '';
  function b64ToBytes(b64) {
    var pad = '='.repeat((4 - b64.length % 4) % 4);
    var raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }
  function pushSupported() {
    return !!VAPID_PUBLIC && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  // ── Install to the phone ─────────────────────────────────────────────────
  // Chrome fires beforeinstallprompt when the app meets the install criteria;
  // we keep the event and hand it back on the button. iOS never fires it, so
  // there the button explains the Share → Add to Home Screen route instead.
  var deferredInstall = null;
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function openShop() { setView('shop'); }

  function refreshInstallButton() {
    var b = $('install-btn'), hint = $('install-hint');
    if ($('profile-install')) $('profile-install').hidden = isStandalone();
    if (!b) return;
    if (isStandalone()) { b.hidden = true; if (hint) hint.hidden = true; return; }
    if (deferredInstall) { b.hidden = false; if (hint) hint.hidden = true; return; }
    if (isIOS()) { b.hidden = false; return; }
    // Chrome without the event yet: keep it out of the way until it is installable.
    b.hidden = true;
    if (hint) hint.hidden = true;
  }
  function installApp() {
    var b = $('install-btn'), hint = $('install-hint');
    if (deferredInstall) {
      var p = deferredInstall;
      deferredInstall = null;
      // Hide it the moment Chrome takes the prompt: if he cancels, the button
      // comes back only when Chrome offers the event again, which it does on
      // the next qualifying visit.
      if (b) b.hidden = true;
      if (hint) hint.hidden = true;
      p.prompt();
      p.userChoice.then(function () { refreshInstallButton(); }).catch(function () { refreshInstallButton(); });
      return;
    }
    if (isIOS() && hint) {
      hint.hidden = false;
      hint.innerHTML = 'من سفاري: دوس على زر المشاركة <b>⬆️</b> تحت، وبعدين <b>إضافة إلى الشاشة الرئيسية</b>، وبعدين <b>إضافة</b>.';
      return;
    }
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredInstall = e;
    refreshInstallButton();
  });
  window.addEventListener('appinstalled', function () {
    deferredInstall = null;
    refreshInstallButton();
  });

  function refreshPushButton() {
    var b = $('push-btn'), note = $('push-note');
    if (!b) return;
    // على الآيفون من غير تثبيت مفيش PushManager خالص: الكارت بيشرح خطوة التثبيت
    if (!pushSupported()) {
      b.hidden = true;
      if (note) note.textContent = isIOS() && !isStandalone()
        ? 'عشان الإشعارات تشتغل على الآيفون، لازم تضيف التطبيق على الشاشة الرئيسية الأول.'
        : 'الإشعارات مش مدعومة في المتصفح ده.';
      return;
    }
    var on = Notification.permission === 'granted';
    b.hidden = on;
    b.disabled = false;
    b.textContent = 'شغّل إشعارات الموبايل';
    if (note) note.textContent = on
      ? 'الإشعارات شغالة على الجهاز ده. هنبلّغك أول ما طلبك يتحرك، حتى لو التطبيق مقفول.'
      : 'دوس تحت واسمح بالإشعارات، وهنبلّغك أول ما طلبك يتحرك حتى لو التطبيق مقفول.';
  }
  function enablePush() {
    if (!pushSupported()) return;
    Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') return null;
      return navigator.serviceWorker.ready.then(function (reg) {
        return reg.pushManager.getSubscription().then(function (sub) {
          if (sub) return sub;
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) });
        });
      }).then(function (sub) {
        var j = sub.toJSON();
        return call('cust_push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
      });
    }).catch(function () {}).then(function () { refreshPushButton(); });
  }

  function renderNotifications(rows) {
    rows = rows || [];
    refreshPushButton();
    refreshInstallButton();
    $('notif-empty').hidden = rows.length > 0;
    $('notif-list').innerHTML = rows.map(function (n) {
      return '<div class="notif-row' + (n.read ? '' : ' unread') + '">' +
        '<div class="notif-head">' + (n.read ? '' : '<span class="notif-dot"></span>') +
        '<span class="notif-title">' + escNum(n.title) + '</span>' +
        (n.created_at ? '<span class="notif-time">' + esc(fmtWhen(n.created_at)) + '</span>' : '') +
        '</div><div class="notif-body">' + escNum(n.body) + '</div></div>';
    }).join('');
  }

  function renderChat(rows) {
    if (!rows || !rows.length) {
      $('chat-list').innerHTML = '<div class="empty-state"><div class="empty-mark">لسه مفيش كلام</div>' +
        '<div class="empty-hint">ابعت للمحل من هنا، وردّه هيوصلك في نفس المكان.</div></div>';
      return;
    }
    var lastDay = null;
    $('chat-list').innerHTML = rows.map(function (m) {
      var day = String(m.created_at || '').slice(0, 10);
      var divider = '';
      if (day && day !== lastDay) { lastDay = day; divider = '<div class="chat-day">' + esc(dayLabel(day)) + '</div>'; }
      var kind = m.kind || 'text';
      var inner = esc(m.body);
      if (kind === 'image' && m.media_path) {
        inner = '<img class="chat-img loading" data-mpath="' + esc(m.media_path) + '" alt="صورة">' +
          (m.body ? '<div style="margin-top:4px">' + esc(m.body) + '</div>' : '');
      } else if (kind === 'voice' && m.media_path) {
        inner = '<audio class="chat-aud" controls preload="metadata" data-mpath="' + esc(m.media_path) + '"></audio>' +
          '<span class="chat-dur">' + chatDur(m.media_dur) + '</span>';
      }
      return divider + '<div class="bubble ' + (m.from_shop ? 'them' : 'me') + (kind !== 'text' ? ' media' : '') + '">' + inner + '</div>';
    }).join('');
    $('chat-list').scrollTop = $('chat-list').scrollHeight;
    maybeChime(rows);
    hydrateChatMedia();
    markChatRead();
  }

  // ── photos and voice notes ──────────────────────────────────────────────
  // The file goes straight to the private bucket through this customer's own
  // session; the message carries only the path. What comes back is a link that
  // lives ten minutes, so the screen asks for a fresh one each time it draws.
  var mediaCache = {};
  function chatDur(sec) {
    var n = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(n / 60) + ':' + ('0' + (n % 60)).slice(-2);
  }
  function chatMedia(body) {
    var payload = Object.assign({ token: state.token }, body || {});
    return fetch(CFG.supabaseUrl + '/functions/v1/chat-media', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }).then(function (r) { return r.json().then(function (j) { j.status = r.status; return j; }); });
  }

  function hydrateChatMedia() {
    var els = document.querySelectorAll('#chat-list [data-mpath]');
    if (!els.length) return;
    var now = Date.now(), need = [];
    for (var i = 0; i < els.length; i++) {
      var path = els[i].getAttribute('data-mpath');
      var hit = mediaCache[path];
      if (hit && hit.exp > now + 30000) {
        if (els[i].getAttribute('src') !== hit.url) els[i].setAttribute('src', hit.url);
        els[i].classList.remove('loading');
      } else if (need.indexOf(path) < 0) need.push(path);
    }
    if (!need.length) return;
    chatMedia({ action: 'sign', paths: need }).then(function (res) {
      if (!res || !res.ok || !res.urls) return;
      var exp = Date.now() + ((Number(res.expires) || 600) * 1000);
      Object.keys(res.urls).forEach(function (p) {
        mediaCache[p] = { url: res.urls[p], exp: exp };
      });
      var all = document.querySelectorAll('#chat-list [data-mpath]');
      for (var k = 0; k < all.length; k++) {
        var u = mediaCache[all[k].getAttribute('data-mpath')];
        if (u) { all[k].setAttribute('src', u.url); all[k].classList.remove('loading'); }
      }
    }).catch(function () {});
  }

  // A phone photo is 3-6 MB; the chat needs about 200 KB.
  function shrinkImage(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        try {
          var max = 1600, w = img.naturalWidth, h = img.naturalHeight;
          if (w > max || h > max) { var k = Math.min(max / w, max / h); w = Math.round(w * k); h = Math.round(h * k); }
          var c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          var dataUrl = c.toDataURL('image/jpeg', 0.82);
          URL.revokeObjectURL(url);
          resolve({ mime: 'image/jpeg', base64: dataUrl.split(',')[1] });
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('الصورة مش مقروءة')); };
      img.src = url;
    });
  }

  // ── the message sound ────────────────────────────────────────────────────
  // Three short tones or silence, made in the browser so nothing is downloaded.
  // The choice is kept on this phone and the shop has its own setting.
  var SOUND_KEY = 'eltarzy.messageSound';
  var SOUNDS = [
    { id: 'chime', name: 'نغمة' },
    { id: 'pop', name: 'طرقة قصيرة' },
    { id: 'bell', name: 'جرس' },
    { id: 'off', name: 'صامت' }
  ];
  function soundId() { try { return localStorage.getItem(SOUND_KEY) || 'chime'; } catch (e) { return 'chime'; } }
  function setSound(id) { try { localStorage.setItem(SOUND_KEY, id); } catch (e) {} }
  function soundName() {
    var hit = SOUNDS.filter(function (x) { return x.id === soundId(); })[0];
    return hit ? hit.name : SOUNDS[0].name;
  }
  function playMessageSound() {
    var id = soundId();
    if (id === 'off') return;
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      var ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume();
      var now = ctx.currentTime;
      var beep = function (freq, start, len, type, vol) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type || 'sine';
        o.frequency.setValueAtTime(freq, now + start);
        g.gain.setValueAtTime(vol == null ? 0.5 : vol, now + start);
        g.gain.exponentialRampToValueAtTime(0.001, now + start + len);
        o.connect(g); g.connect(ctx.destination);
        o.start(now + start); o.stop(now + start + len + 0.02);
      };
      if (id === 'pop') beep(520, 0, 0.12, 'sine', 0.45);
      else if (id === 'bell') { beep(1046.5, 0, 0.8, 'triangle', 0.35); beep(1568, 0.02, 0.6, 'sine', 0.15); }
      else { beep(880, 0, 0.3, 'sine', 0.6); beep(1318.5, 0.14, 0.32, 'triangle', 0.45); }
      setTimeout(function () { try { ctx.close(); } catch (e) {} }, 1400);
    } catch (e) {}
  }
  function soundButton() {
    var b = $('chat-sound');
    if (b) b.setAttribute('data-muted', soundId() === 'off' ? '1' : '0');
  }
  function nextSound() {
    var i = 0;
    SOUNDS.forEach(function (x, k) { if (x.id === soundId()) i = k; });
    setSound(SOUNDS[(i + 1) % SOUNDS.length].id);
    soundButton();
    playMessageSound();
    setOnline(true, '');
    var bar = $('offline-bar');
    if (bar) { bar.hidden = false; bar.textContent = 'صوت الرسايل: ' + soundName(); setTimeout(function () { bar.hidden = true; }, 1600); }
  }
  var lastSeenShopMsg = null;
  function maybeChime(rows) {
    if (!Array.isArray(rows) || !rows.length) return;
    var newest = rows.filter(function (m) { return m.from_shop; }).slice(-1)[0];
    if (!newest) return;
    var key = String(newest.id || newest.client_id || '');
    if (lastSeenShopMsg === null) { lastSeenShopMsg = key; return; }
    if (key && key !== lastSeenShopMsg) { lastSeenShopMsg = key; playMessageSound(); }
  }

  function sendChatMedia(kind, path, mime, dur) {
    var clientId = 'm' + Date.now() + Math.random().toString(16).slice(2);
    var cur = (state.data.chat || []).slice();
    cur.push({ from_shop: false, body: '', kind: kind, media_path: path, media_mime: mime, media_dur: dur, created_at: new Date().toISOString(), client_id: clientId });
    state.data.chat = cur;
    renderChat(cur);
    return call('cust_chat_send', { p_body: null, p_client_id: clientId, p_kind: kind, p_media_path: path, p_media_mime: mime, p_media_dur: dur })
      .then(function () { if (rt) rt.send('change', { kind: 'chat' }); refresh(); });
  }

  function chatPhoto() {
    if (!state.token) return;
    var input = $('chat-photo-input');
    input.value = '';
    input.click();
  }
  function chatPhotoChosen(input) {
    var file = input && input.files && input.files[0];
    if (!file) return;
    var btn = $('chat-photo');
    btn.disabled = true; btn.classList.add('busy');
    shrinkImage(file).then(function (img) {
      return chatMedia({ action: 'upload', kind: 'image', mime: img.mime, data: img.base64 });
    }).then(function (up) {
      if (!up || !up.ok) throw new Error((up && up.error) || 'تعذر رفع الصورة');
      return sendChatMedia('image', up.path, 'image/jpeg', null);
    }).catch(function (e) {
      setOnline(false, e && e.message ? e.message : 'تعذر إرسال الصورة');
    }).then(function () {
      btn.disabled = false; btn.classList.remove('busy');
    });
  }

  // One tap starts the recording, the next stops it. Sixty seconds is the cap.
  var rec = null, recChunks = [], recStart = 0, recTimer = null;
  function chatMic() {
    if (!state.token) return;
    var btn = $('chat-mic');
    if (rec) { rec.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) { setOnline(false, 'التسجيل مش مدعوم على المتصفح ده'); return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      recChunks = [];
      var mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : (MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '');
      rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recStart = Date.now();
      rec.ondataavailable = function (e) { if (e.data && e.data.size) recChunks.push(e.data); };
      rec.onstop = function () {
        clearInterval(recTimer);
        btn.classList.remove('rec'); btn.classList.add('busy'); btn.disabled = true;
        var dur = Math.min(60, Math.round((Date.now() - recStart) / 1000));
        var type = rec.mimeType || 'audio/webm';
        var blob = new Blob(recChunks, { type: type });
        stream.getTracks().forEach(function (t) { t.stop(); });
        rec = null;
        $('chat-text').placeholder = 'اكتب رسالة للمحل';
        if (!blob.size) { btn.disabled = false; btn.classList.remove('busy'); return; }
        btn.classList.add('busy');
        var fr = new FileReader();
        var done = new Promise(function (resolve, reject) { fr.onload = resolve; fr.onerror = reject; });
        fr.readAsDataURL(blob);
        done.then(function () {
          var mimeOut = type.indexOf('mp4') >= 0 ? 'audio/mp4' : 'audio/webm';
          return chatMedia({ action: 'upload', kind: 'voice', mime: mimeOut, data: String(fr.result).split(',')[1] });
        }).then(function (up) {
          if (!up || !up.ok) throw new Error((up && up.error) || 'تعذر رفع التسجيل');
          return sendChatMedia('voice', up.path, 'audio/webm', dur);
        }).catch(function (e) {
          setOnline(false, e && e.message ? e.message : 'تعذر إرسال التسجيل');
        }).then(function () {
          btn.disabled = false; btn.classList.remove('busy');
        });
      };
      rec.start();
      btn.classList.add('rec'); btn.setAttribute('aria-pressed', 'true');
      recTimer = setInterval(function () {
        var s2 = Math.round((Date.now() - recStart) / 1000);
        $('chat-text').placeholder = 'بيسجل… ' + chatDur(s2) + ' — دوس المايك تاني للوقف';
        if (s2 >= 60 && rec) rec.stop();
      }, 500);
      $('chat-text').placeholder = 'بيسجل… 0:00 — دوس المايك تاني للوقف';
    }).catch(function () { setOnline(false, 'مش قادر أوصل للمايك'); });
  }

  // The customer's side of the read receipt: while he has the chat open, the
  // shop's messages are marked as read in the cloud, and the shop's screen shows
  // "اتقرأت" under them. Nothing comes back the other way: this app never asks
  // for, and never receives, whether the shop read his messages.
  var lastReadPing = 0;
  function markChatRead() {
    if (!state.token || state.view !== 'chat' || document.hidden) return;
    var now = Date.now();
    if (now - lastReadPing < 3000) return;
    lastReadPing = now;
    call('cust_chat_read', {}).catch(function () {});
  }

  function renderPoints(p) {
    p = p || {};
    var bal = Number(p.balance) || 0;
    var settings = p.settings || {};
    var tiers = (p.tiers || []).slice().sort(function (a, b) { return a.points_required - b.points_required; });
    var next = null, reached = null;
    for (var i = 0; i < tiers.length; i++) {
      if (tiers[i].points_required <= bal) reached = tiers[i];
      else if (!next) next = tiers[i];
    }
    $('points-balance').textContent = bal.toLocaleString('en-US');
    var level = p.level || (bal >= 1000 ? 'عميل ذهبي' : (bal >= 500 ? 'عميل مميز' : null));
    $('points-caption').textContent = level || 'نقطة';
    var line;
    if (settings.enabled === false) line = 'برنامج النقاط متوقف دلوقتي في المحل.';
    else if (next) {
      var per = Number(settings.egp_per_point) > 0 ? Number(settings.egp_per_point) : 10;
      var egpLeft = (next.points_required - bal) * per;
      line = 'فاضل ' + egpLeft.toLocaleString('en-US') + ' ج.م وتوصل لخصم <span dir="ltr">' + next.discount_percent + '%</span>';
    }
    else if (reached) line = 'وصلت لأعلى خصم: <span dir="ltr">' + reached.discount_percent + '%</span>';
    else line = 'أول ما تجمع نقاط هتلاقي الخصومات هنا.';
    // His ladder, in his own words on the customer's screen: the discount he
    // used, that his points stayed put, and which rung comes next.
    var meL = (state.data && state.data.me) || {};
    if (meL.ladder) {
      var used = Number(meL.loyalty_use_count) || 0;
      line += used > 0
        ? '<div style="margin-top:6px">استخدمت خصمك ' + used + ' مرة، ونقاطك زي ما هي. خصمك الجاي <span dir="ltr">' + meL.ladder.current_percent + '%</span>.</div>'
        : '<div style="margin-top:6px">خصمك الجاي <span dir="ltr">' + meL.ladder.current_percent + '%</span> (استخدام ' + meL.ladder.rung + ' من ' + meL.ladder.of + ').</div>';
    }
    $('points-next').innerHTML = line;
    var track = $('points-track');
    if (tiers.length && settings.enabled !== false) {
      var base = reached ? reached.points_required : 0;
      var target = next ? next.points_required : base;
      var pct = target > base ? Math.max(0, Math.min(100, ((bal - base) / (target - base)) * 100)) : 100;
      $('points-fill').style.width = pct.toFixed(1) + '%';
      track.hidden = false;
    } else {
      track.hidden = true;
    }
    // المستوى اللي هو واقف فيه، من شرائح المحل نفسها: مفيش أسماء مخترعة،
    // الرقم والخصم اللي المحل حاططهم بس.
    var rungNow = 0;
    for (var j = 0; j < tiers.length; j++) { if (tiers[j].points_required <= bal) rungNow = j + 1; }
    var lvlBox = $('points-level');
    if (lvlBox) {
      if (!tiers.length) { lvlBox.hidden = true; }
      else {
        lvlBox.hidden = false;
        var cur = rungNow ? tiers[rungNow - 1] : null;
        lvlBox.innerHTML =
          '<div class="level-title">مستواك</div>' +
          '<div class="level-main">' + (cur ? 'المستوى ' + rungNow + ' من ' + tiers.length : 'لسه قبل أول مستوى') + '</div>' +
          '<div class="level-note">' + (cur
            ? 'خصم <span dir="ltr">' + esc(cur.discount_percent) + '%</span> على طلباتك'
            : 'أول مستوى عند ' + tiers[0].points_required + ' نقطة') + '</div>';
      }
    }
    $('points-tiers').innerHTML = tiers.length ? tiers.map(function (t) {
      var on = bal >= t.points_required;
      var now = (rungNow && tiers[rungNow - 1] === t);
      return '<div class="tier' + (on ? ' tier-on' : '') + (now ? ' tier-now' : '') + '">' +
        '<span class="tier-name">خصم <span dir="ltr">' + esc(t.discount_percent) + '%</span></span>' +
        '<span class="tier-state">' + (on ? 'متاحة' : 'فاضل ' + ((t.points_required - bal) * (Number(settings.egp_per_point) > 0 ? Number(settings.egp_per_point) : 10)).toLocaleString('en-US') + ' ج.م') + '</span>' +
        '</div>';
    }).join('') : '<div class="muted">المحل لسه مضبطش شرائح الخصم.</div>';
    var led = p.ledger || [];
    $('points-empty').hidden = led.length > 0;
    $('points-ledger').innerHTML = led.map(function (l) {
      var pts = Number(l.points) || 0;
      return '<div class="row"><span class="row-main">' + esc(l.note || l.kind || '') +
        '<span class="row-date">' + esc(fmtDate(l.created_at)) + '</span></span>' +
        '<span class="pts' + (pts < 0 ? ' minus' : '') + '">' + (pts > 0 ? '+' : '') + esc(Number(pts).toLocaleString('en-US')) + '</span></div>';
    }).join('');
  }

  // ── حسابي ─────────────────────────────────────────────────────────────────
  // The account screen holds the one thing that used to sit in the brand band:
  // خروج. It is a plain row on the app's own surface, so it follows the theme
  // the phone is in instead of being painted white on the dark header.
  function renderProfile(me) {
    me = me || state.data.me || load('me') || {};
    var name = String(me.name || '').trim();
    $('profile-avatar').textContent = name ? name.charAt(0) : '؟';
    $('profile-name').textContent = name || 'بيك';
    $('profile-phone').textContent = me.phone || '';
    $('profile-points').textContent = Number(me.points_balance || 0).toLocaleString('en-US');
    var ladder = me.ladder;
    $('profile-discount').textContent = (ladder && Number(ladder.current_percent) > 0)
      ? ladder.current_percent + '%' : '—';
    if ($('profile-install')) $('profile-install').hidden = isStandalone();
  }

  // ── صفحة المحل: العنوان والمواعيد والواتساب واللوكيشن والتقييم ─────────────
  // الحقول اللي المحل مسجّلهاش مابتظهرش خالص، والشاشة بتقول إن البيانات لسه
  // ماوصلتش بدل ما تعرض عنوان فاضي أو تخترع واحد.
  function mapsHref(sh) {
    if (sh.lat && sh.lng) return 'https://www.google.com/maps/search/?api=1&query=' + sh.lat + ',' + sh.lng;
    if (sh.address) return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(sh.address);
    return '';
  }
  function waHref(phone) {
    var digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.indexOf('0') === 0) digits = '2' + digits;
    return 'https://wa.me/' + digits;
  }
  function renderShop(sh) {
    sh = sh || {};
    var rows = [];
    if (sh.address) {
      var m = mapsHref(sh);
      rows.push('<a class="shop-row" href="' + m + '" target="_blank" rel="noopener">' +
        '<span class="shop-row-k">العنوان</span><span class="shop-row-v">' + esc(sh.address) + '</span></a>');
    }
    if (sh.hours) rows.push('<div class="shop-row"><span class="shop-row-k">المواعيد</span><span class="shop-row-v">' + esc(sh.hours) + '</span></div>');
    if (sh.phone) {
      var wa = waHref(sh.whatsapp || sh.phone);
      rows.push('<a class="shop-row" href="tel:' + esc(sh.phone) + '"><span class="shop-row-k">التليفون</span><span class="shop-row-v" dir="ltr">' + esc(sh.phone) + '</span></a>');
      if (wa) rows.push('<a class="shop-row shop-row-wa" href="' + wa + '" target="_blank" rel="noopener"><span class="shop-row-k">واتساب</span><span class="shop-row-v">كلّم المحل</span></a>');
    }
    var avg = sh.rating_avg ? Number(sh.rating_avg) : 0;
    var count = Number(sh.rating_count || 0);
    var rateBox = count
      ? '<div class="shop-rate"><div class="shop-rate-num">' + avg.toFixed(1) + '</div>' +
        '<div class="shop-rate-stars">' + starsRow(Math.round(avg), false) + '</div>' +
        '<div class="shop-rate-count">' + count + (count === 1 ? ' تقييم' : ' تقييم') + '</div></div>'
      : '';
    if (!rows.length && !rateBox) {
      $('shop-body').innerHTML =
        '<div class="shop-empty">المحل لسه ماسجّلش العنوان والمواعيد. أول ما يسجّلهم هتلاقيهم هنا.</div>';
      return;
    }
    $('shop-body').innerHTML =
      (rateBox ? '<div class="card shop-head-card">' + rateBox + '</div>' : '') +
      (rows.length ? '<div class="card shop-rows">' + rows.join('') + '</div>' : '');
  }

  function refresh() {
    if (!state.token) return;
    var view = state.view;
    var jobs = [];
    // Skeleton for every screen that waits on the shop's server: the shape of
    // what is coming, so the page does not jump when the data lands. A screen
    // we already hold data for goes straight to the data.
    var cached = state.data[view];
    var hasCache = view === 'points' ? !!cached : !!(cached && cached.length);
    showSkel(view, !hasCache);
    if (view === 'orders') {
      $('orders-empty').hidden = true;
      $('orders-error').hidden = true;
    }
    if (view === 'orders') {
      jobs.push(call('cust_me', {}).then(function (me) {
        $('hero-name').textContent = (me && me.name) || 'بيك';
        $('hero-points').textContent = ((me && me.points_balance) || 0) + ' نقطة';
        store('me', me);
        state.data.me = me;
        // No code step. When the switch is on and this number is already the
        // shop's customer, the account is empty until the receipt in his hand
        // says whose it is: one card, one field, one button.
        var pending = !!(me && me.pending_link);
        if ($('link-panel')) $('link-panel').hidden = !pending;
        if ($('orders-list')) $('orders-list').hidden = pending;
        if ($('orders-empty')) $('orders-empty').hidden = true;
      }));
      jobs.push(call('cust_orders', {}).then(function (rows) { state.data.orders = rows; store('orders', rows); renderOrders(rows); showSkel('orders', false); }));
      // تقييم العميل لطلباته: بيتبني عليه كارت «قيّم الخدمة» في شاشة الطلب
      jobs.push(call('cust_my_ratings', {}).then(function (rs) {
        state.data.ratings = rs || []; store('ratings', state.data.ratings);
      }).catch(function () {}));
    } else if (view === 'notifications') {
      jobs.push(call('cust_notifications', { p_mark_read: true }).then(function (rows) { state.data.notifications = rows; store('notifications', rows); renderNotifications(rows); showSkel('notifications', false); }));
    } else if (view === 'chat') {
      jobs.push(call('cust_chat_list', {}).then(function (rows) { state.data.chat = rows; store('chat', rows); renderChat(rows); showSkel('chat', false); }));
    } else if (view === 'points') {
      jobs.push(call('cust_points', {}).then(function (p) { state.data.points = p; store('points', p); renderPoints(p); showSkel('points', false); }));
    } else if (view === 'shop') {
      jobs.push(call('cust_shop', {}).then(function (sh) { state.data.shop = sh; renderShop(sh); }));
    } else if (view === 'profile') {
      renderProfile(state.data.me || load('me'));
      jobs.push(call('cust_me', {}).then(function (me) { state.data.me = me; store('me', me); renderProfile(me); }));
    } else if (view === 'detail' && state.detailId) {
      // The detail screen has to redraw itself: after دفعت or an express request
      // the customer is still looking at it, and the answer is on that card.
      // me first: the pay card needs the shop's address, and on the first open
      // that call may not have landed yet
      jobs.push(call('cust_me', {}).then(function (me) {
        state.data.me = me; store('me', me);
        return call('cust_orders', {});
      }).then(function (rows) {
        state.data.orders = rows; store('orders', rows);
        var cur = (rows || []).filter(function (r) { return r.id === state.detailId; })[0];
        if (cur) openDetail(cur, true);
      }));
    }
    return Promise.all(jobs).then(function () { setOnline(true); }).catch(function () {
      setOnline(false);
      showSkel(view, false);
      // Offline: show the last data the phone saw.
      if (view === 'orders') {
        var cached = state.data.orders || load('orders');
        if (cached && cached.length) { renderOrders(cached); }
        else {
          // nothing cached and the shop's server did not answer: say so, do not pretend it is empty
          $('orders-skeleton').hidden = true;
          $('orders-empty').hidden = true;
          $('orders-list').innerHTML = '';
          $('orders-error').hidden = false;
          setOnline(false, 'لا يوجد اتصال');
        }
        var me = load('me');
        if (me) {
          $('hero-name').textContent = me.name || 'بيك';
          $('hero-points').textContent = (me.points_balance || 0) + ' نقطة';
        }
      }
      if (view === 'notifications') renderNotifications(load('notifications'));
      if (view === 'chat') renderChat(load('chat'));
      if (view === 'points') renderPoints(load('points'));
    });
  }

  if ($('push-btn')) $('push-btn').addEventListener('click', enablePush);
  if ($('install-btn')) $('install-btn').addEventListener('click', installApp);
  if ($('profile-logout')) $('profile-logout').addEventListener('click', signOut);
  if ($('profile-shop')) $('profile-shop').addEventListener('click', function () { setView('shop'); });
  if ($('shop-back')) $('shop-back').addEventListener('click', function () { setView('profile'); });
  if ($('profile-install')) $('profile-install').addEventListener('click', function () {
    // Android Chrome hands us a real install prompt; everywhere else (iPhone
    // has none) the install page says what to press, step by step.
    if (deferredInstall) { installApp(); return; }
    location.href = 'install.html';
  });
  function sendChatMessage() {
    var text = $('chat-text').value.trim();
    if (!text) return;
    $('chat-text').value = '';
    var clientId = 'c' + Date.now() + Math.random().toString(16).slice(2);
    // Show immediately so the chat feels instant, then reconcile with server.
    var cur = (state.data.chat || []).slice();
    cur.push({ from_shop: false, body: text, created_at: new Date().toISOString(), client_id: clientId });
    state.data.chat = cur;
    renderChat(cur);
    call('cust_chat_send', { p_body: text, p_client_id: clientId }).then(function () {
      if (rt) rt.send('change', { kind: 'chat' });
      refresh();
    }).catch(function () {
      $('chat-text').value = text; // keep it so nothing is lost offline
      setOnline(false, 'تعذر إرسال الرسالة - جرب تاني');
    });
  }
  $('chat-send').addEventListener('click', sendChatMessage);
  if ($('chat-text')) $('chat-text').addEventListener('input', pingTyping);
  if ($('chat-photo')) $('chat-photo').addEventListener('click', chatPhoto);
  if ($('chat-photo-input')) $('chat-photo-input').addEventListener('change', function () { chatPhotoChosen(this); });
  if ($('chat-mic')) $('chat-mic').addEventListener('click', chatMic);
  if ($('chat-sound')) { soundButton(); $('chat-sound').addEventListener('click', nextSound); }
  if ($('chat-plus')) $('chat-plus').addEventListener('click', function () {
    var t = $('chat-tray');
    if (t) t.hidden = !t.hidden;
  });

  // Emoji: a plain grid, no library, dropped into the box at the caret so he can
  // put one in the middle of a sentence.
  var EMOJI = '😀 😄 😊 🙂 😉 😍 🥰 😘 😎 🤔 😅 😢 😭 😡 🤗 😴 👍 👌 🙏 👏 💪 🤝 ✌️ ❤️ 🔥 ✨ 🎉 ✅ ⏰ 📦 📏 ✂️ 🧵 👕 👖 🧥 👗 🧢 🧦 🚚 💰 💳 ⭐ 🌹'.split(' ');
  function buildEmoji() {
    var pop = $('chat-emoji-pop');
    if (!pop || pop.dataset.built) return;
    pop.innerHTML = EMOJI.map(function (e) {
      return '<button type="button" data-e="' + e + '">' + e + '</button>';
    }).join('');
    pop.dataset.built = '1';
    pop.addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('button[data-e]') : null;
      if (!b) return;
      var input = $('chat-text');
      var start = input.selectionStart == null ? input.value.length : input.selectionStart;
      var end = input.selectionEnd == null ? start : input.selectionEnd;
      input.value = input.value.slice(0, start) + b.dataset.e + input.value.slice(end);
      var pos = start + b.dataset.e.length;
      input.focus();
      try { input.setSelectionRange(pos, pos); } catch (e) {}
    });
  }
  if ($('chat-emoji')) $('chat-emoji').addEventListener('click', function () {
    buildEmoji();
    var pop = $('chat-emoji-pop');
    pop.hidden = !pop.hidden;
    if (!pop.hidden) $('chat-text').focus();
  });
  document.addEventListener('click', function (ev) {
    var pop = $('chat-emoji-pop');
    if (!pop || pop.hidden) return;
    if (ev.target === $('chat-emoji') || pop.contains(ev.target)) return;
    pop.hidden = true;
  });
  $('chat-text').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); sendChatMessage(); }
  });

  // ── live updates ─────────────────────────────────────────────────────────
  // One channel per shop. The shop broadcasts after it pushes, the app
  // broadcasts after it sends, so a new message or a changed order lands on the
  // screen with no pull and no refresh button.
  var rt = null, liveTimer = null;
  function liveRefresh(ms) {
    if (liveTimer) return;
    liveTimer = setTimeout(function () {
      liveTimer = null;
      if (state.token && !document.hidden) refresh();
    }, ms || 250);
  }
  function startLive() {
    if (rt || !window.ElRealtime) return;
    rt = ElRealtime.create({
      url: CFG.supabaseUrl, key: CFG.anonKey, topic: 'shop:' + CFG.shopId,
      onEvent: function (data) {
        // «بيكتب…» is a hint, not a change: it shows for four seconds and does
        // not cost a reload.
        if (data && data.type === 'typing' && data.who === 'shop') { showShopTyping(); return; }
        liveRefresh(250);
      }
    });
    rt.start();
  }

  var typingTimer = null;
  function showShopTyping() {
    var el = $('chat-typing');
    if (!el) return;
    if (state.view !== 'chat') return;
    el.hidden = false;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(function () { el.hidden = true; }, 4000);
  }

  // My own id, once, so the shop knows which conversation is being written in.
  var myIdAsked = false;
  function ensureMyId() {
    if (state.me_id || myIdAsked || !state.token) return;
    myIdAsked = true;
    call('cust_whoami', {}).then(function (id) { if (id) state.me_id = id; }).catch(function () { myIdAsked = false; });
  }

  var lastTypingPing = 0;
  function pingTyping() {
    if (!rt || !state.token || state.view !== 'chat') return;
    ensureMyId();
    var now = Date.now();
    if (now - lastTypingPing < 2500) return;
    lastTypingPing = now;
    try { rt.send('typing', { type: 'typing', who: 'customer', customer: state.me_id || null, at: now }); } catch (e) {}
  }

  function start() {
    showApp();
    setView('orders');
    refresh();
    startLive();
  }

  window.addEventListener('online', function () { refresh(); });
  window.addEventListener('offline', function () { setOnline(false); });
  if ($('link-go')) {
    $('link-go').addEventListener('click', function () {
      var code = ($('link-code').value || '').trim();
      var msg = $('link-msg');
      if (!code) { msg.hidden = false; msg.textContent = 'اكتب كود الفاتورة أو رقمها'; return; }
      $('link-go').disabled = true;
      call('cust_link_receipt', { p_code: code }).then(function () {
        $('link-go').disabled = false;
        msg.hidden = true;
        $('link-panel').hidden = true;
        $('orders-list').hidden = false;
        refresh();
      }).catch(function (e) {
        $('link-go').disabled = false;
        msg.hidden = false;
        msg.textContent = (e && e.message) || 'مش لاقي فاتورة بالكود ده';
      });
    });
  }
  if ($('orders-retry')) {
    $('orders-retry').addEventListener('click', function () {
      $('orders-error').hidden = true;
      $('orders-skeleton').hidden = false;
      refresh();
    });
  }
  // A slow safety net only: the shop's live channel does the real work, and a
  // phone coming back to the foreground re-reads at once.
  setInterval(function () { if (state.token && !document.hidden) refresh(); }, 300000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.token) { refresh(); if (rt && !rt.isJoined()) rt.start(); }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  // A new shell taking over means the page in hand was built from older files:
  // reload once so markup and assets come from the same build.
  var reloadedForShell = false;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (reloadedForShell) return;
    reloadedForShell = true;
    location.reload();
  });
  }

  refreshInstallButton();
  var saved = load('token');
  if (saved) { state.token = saved; start(); } else { showAuth(); }
})();
