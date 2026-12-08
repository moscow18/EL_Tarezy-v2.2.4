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

  function setOnline(on) { $('offline-bar').hidden = on; }

  function showAuth() {
    $('screen-auth').hidden = false;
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
    mode = m;
    $('tab-login').classList.toggle('active', m === 'login');
    $('tab-signup').classList.toggle('active', m === 'signup');
    $('name-field').hidden = m !== 'signup';
    $('auth-submit').textContent = m === 'login' ? 'دخول' : 'إنشاء حساب';
  }

  function authMessage(text) {
    var el = $('auth-msg');
    el.textContent = text || '';
    el.hidden = !text;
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

  $('auth-submit').addEventListener('click', function () {
    var phone = normPhone($('auth-phone').value);
    var pass = $('auth-pass').value;
    var name = $('auth-name').value.trim();
    if (!phone || !pass) { authMessage('اكتب رقم الموبايل وكلمة المرور'); return; }
    if (!/^01[0125][0-9]{8}$/.test(phone)) { authMessage('رقم الموبايل لازم يكون 11 رقم ويبدأ بـ 01'); return; }
    authMessage('');
    var fn = mode === 'login' ? 'cust_login' : 'cust_signup';
    var args = mode === 'login'
      ? { p_shop: CFG.shopId, p_phone: phone, p_password: pass }
      : { p_shop: CFG.shopId, p_name: name, p_phone: phone, p_password: pass };
    rpc(fn, args).then(function (res) {
      if (!res || res.error) { authMessage((res && res.error) || 'حصلت مشكلة، جرب تاني'); return; }
      state.token = res.token;
      store('token', res.token);
      start();
    }).catch(function () { authMessage('مفيش اتصال، جرب تاني'); });
  });

  function signOut() {
    state.token = null;
    store('token', null);
    showAuth();
  }
  $('btn-logout').addEventListener('click', signOut);

  // ── views ───────────────────────────────────────────────────────────────
  var titles = { orders: 'طلباتي', notifications: 'الإشعارات', chat: 'الشات', points: 'النقاط' };
  Array.prototype.forEach.call(document.querySelectorAll('.tabbar-item'), function (btn) {
    btn.addEventListener('click', function () { setView(btn.getAttribute('data-view')); });
  });

  function setView(view) {
    state.view = view;
    Array.prototype.forEach.call(document.querySelectorAll('.tabbar-item'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === view);
    });
    ['orders', 'notifications', 'chat', 'points'].forEach(function (v) {
      $('view-' + v).hidden = v !== view;
    });
    $('top-title').textContent = titles[view];
    refresh();
  }

  function renderOrders(rows) {
    rows = rows || [];
    $('orders-empty').hidden = rows.length > 0;
    $('orders-list').innerHTML = rows.map(function (o) {
      var items = (o.items || []).map(function (it) { return esc(it.service_name) + ' × ' + esc(it.quantity); }).join(' · ');
      return '<div class="card order">' +
        '<div class="order-head"><span class="order-no">' + esc(o.invoice_number) + '</span>' +
        '<span class="status">' + esc(o.status) + '</span></div>' +
        '<div class="muted">' + esc(o.invoice_date) + (o.tailor_name ? ' · ' + esc(o.tailor_name) : '') + '</div>' +
        (items ? '<div class="order-items">' + items + '</div>' : '') +
        '<div class="order-foot"><span></span>' +
        '<span class="amount">' + esc(o.net_total) + ' ج.م</span></div>' +
        (Number(o.remaining) > 0 ? '<div class="muted">المتبقي: ' + esc(o.remaining) + ' ج.م</div>' : '') +
        '</div>';
    }).join('');
  }

  function renderNotifications(rows) {
    rows = rows || [];
    $('notif-empty').hidden = rows.length > 0;
    $('notif-list').innerHTML = rows.map(function (n) {
      return '<div class="card notif' + (n.read ? '' : ' unread') + '">' +
        '<div class="notif-title">' + esc(n.title) + '</div>' +
        '<div class="muted">' + esc(n.body) + '</div></div>';
    }).join('');
  }

  function renderChat(rows) {
    if (!rows || !rows.length) { $('chat-list').innerHTML = '<div class="empty">ابدأ محادثة مع المحل</div>'; return; }
    rows = rows || [];
    $('chat-list').innerHTML = rows.map(function (m) {
      return '<div class="bubble ' + (m.from_shop ? 'them' : 'me') + '">' + esc(m.body) + '</div>';
    }).join('');
    $('chat-list').scrollTop = $('chat-list').scrollHeight;
  }

  function renderPoints(p) {
    p = p || {};
    $('points-balance').textContent = p.balance || 0;
    $('points-tiers').innerHTML = (p.tiers || []).map(function (t) {
      return '<div class="tier"><span>' + esc(t.points_required) + ' نقطة</span><span>' + esc(t.discount_percent) + '% خصم</span></div>';
    }).join('');
    $('points-ledger').innerHTML = (p.ledger || []).map(function (l) {
      var pts = Number(l.points) || 0;
      return '<div class="row"><span>' + esc(l.note || l.kind) + '</span><span>' + (pts > 0 ? '+' : '') + esc(pts) + '</span></div>';
    }).join('');
  }

  function refresh() {
    if (!state.token) return;
    var view = state.view;
    var jobs = [];
    if (view === 'orders') {
      jobs.push(call('cust_me', {}).then(function (me) {
        $('hero-name').textContent = (me && me.name) || 'بيك';
        $('hero-points').textContent = 'نقاطك: ' + ((me && me.points_balance) || 0);
        store('me', me);
      }));
      jobs.push(call('cust_orders', {}).then(function (rows) { state.data.orders = rows; store('orders', rows); renderOrders(rows); }));
    } else if (view === 'notifications') {
      jobs.push(call('cust_notifications', { p_mark_read: true }).then(function (rows) { store('notifications', rows); renderNotifications(rows); }));
    } else if (view === 'chat') {
      jobs.push(call('cust_chat_list', {}).then(function (rows) { store('chat', rows); renderChat(rows); }));
    } else if (view === 'points') {
      jobs.push(call('cust_points', {}).then(function (p) { store('points', p); renderPoints(p); }));
    }
    return Promise.all(jobs).then(function () { setOnline(true); }).catch(function () {
      setOnline(false);
      // Offline: show the last data the phone saw.
      if (view === 'orders') { renderOrders(state.data.orders || load('orders')); var me = load('me'); if (me) { $('hero-name').textContent = me.name || 'بيك'; $('hero-points').textContent = 'نقاطك: ' + (me.points_balance || 0); } }
      if (view === 'notifications') renderNotifications(load('notifications'));
      if (view === 'chat') renderChat(load('chat'));
      if (view === 'points') renderPoints(load('points'));
    });
  }

  $('chat-send').addEventListener('click', function () {
    var text = $('chat-text').value.trim();
    if (!text) return;
    $('chat-text').value = '';
    var clientId = 'c' + Date.now() + Math.random().toString(16).slice(2);
    call('cust_chat_send', { p_body: text, p_client_id: clientId }).then(refresh).catch(function () {
      $('chat-text').value = text; // keep it so nothing is lost offline
    });
  });

  function start() {
    showApp();
    setView('orders');
    refresh();
  }

  window.addEventListener('online', function () { refresh(); });
  window.addEventListener('offline', function () { setOnline(false); });
  setInterval(function () { if (state.token && !document.hidden) refresh(); }, 30000);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  var saved = load('token');
  if (saved) { state.token = saved; start(); } else { showAuth(); }
})();
