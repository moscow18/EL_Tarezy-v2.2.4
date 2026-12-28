// تطبيق صاحب المحل: الربط بالموبايل، فصل الصلاحيات عن الصنايعي والعميل،
// والأرقام اللي بتظهر على كل شاشة. قاعدة في الذاكرة ببيانات وهمية.
const Database = require('better-sqlite3');
const fs = require('fs');
const http = require('http');
const assert = require('assert');
const v14 = require('../database/redesign-v14');
const ownerApp = require('../database/owner-app');
const { createHandler } = require('../api-server');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
v14.migrate(db, runSafe);
ownerApp.migrate(db, runSafe);
runSafe("ALTER TABLE company_settings ADD COLUMN day_cutoff_hour INTEGER DEFAULT 0");

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

// ─── بيانات وهمية ─────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const TODAY = localDate();
const YESTERDAY = localDate(new Date(Date.now() - 86400000));
const OVERDUE_PICKUP = (() => { const d = new Date(Date.now() - 2 * 86400000); return localDate(d) + 'T14:30'; })();

db.prepare("INSERT INTO company_settings (id, company_name) VALUES (1, 'محل الترزي')").run();
const t1 = Number(db.prepare("INSERT INTO employees (name, job_title, app_access) VALUES ('محمود','ترزي',1)").run().lastInsertRowid);
const t2 = Number(db.prepare("INSERT INTO employees (name, job_title, app_access) VALUES ('سيد','خياط',0)").run().lastInsertRowid);
const cashier = Number(db.prepare("INSERT INTO employees (name, job_title) VALUES ('حسن','كاشير')").run().lastInsertRowid);
const c1 = Number(db.prepare("INSERT INTO customers (name, phone, current_balance, points_balance) VALUES ('أحمد فتحي','01000000001',200,50)").run().lastInsertRowid);
const c2 = Number(db.prepare("INSERT INTO customers (name, phone, current_balance) VALUES ('منى سيد','01000000002',0)").run().lastInsertRowid);

const insInv = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, employee_id, tailor_id, invoice_date, status, net_total, amount_paid, remaining,
  is_held, needs_pricing, pickup_at, express_percent, delivered_at, work_started_at, ready_at, source)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
const addInv = (o) => Number(insInv.run(o.number, o.customer_id ?? c1, cashier, o.tailor_id ?? t1, o.date || TODAY, o.status || 'استلام الطلب',
  o.net || 0, o.paid || 0, o.remaining ?? ((o.net || 0) - (o.paid || 0)), o.held || 0, o.pricing || 0, o.pickup || null,
  o.express || 0, o.delivered || null, o.started || null, o.ready || null, o.source || null).lastInsertRowid);

const invA = addInv({ number: 'INV-1', status: 'استلام الطلب', net: 300, paid: 100 });
const invB = addInv({ number: 'INV-2', status: 'تحت الشغل', net: 500, paid: 500, started: '2026-12-28 08:00:00' });
const invC = addInv({ number: 'INV-3', status: 'في انتظار الاستلام', net: 200, paid: 0, tailor_id: t2, ready: '2026-12-28 09:00:00' });
const invD = addInv({ number: 'INV-4', status: 'تم التسليم', net: 400, paid: 400, delivered: '2026-12-28 10:00:00', customer_id: c2 });
const invE = addInv({ number: 'INV-5', status: 'تحت الشغل', net: 700, paid: 700, date: YESTERDAY, tailor_id: t2 });
const invF = addInv({ number: 'INV-6', status: 'استلام الطلب', net: 0, held: 1, pricing: 1, source: 'craftsman' });
const invG = addInv({ number: 'INV-7', status: 'تحت الشغل', net: 150, paid: 0, pickup: OVERDUE_PICKUP });
const invH = addInv({ number: 'INV-8', status: 'تحت الشغل', net: 100, paid: 0, express: 50 });

db.prepare('INSERT INTO invoice_items (invoice_id, service_name, category_name, quantity, sell_price, total) VALUES (?,?,?,?,?,?)')
  .run(invB, 'تفصيل بدلة', 'تفصيل', 1, 500, 500);
db.prepare('INSERT INTO invoice_items (invoice_id, service_name, category_name, quantity, sell_price, total) VALUES (?,?,?,?,?,?)')
  .run(invB, 'تقصير بنطلون', 'تصليح', 2, 0, 0);

const insT = db.prepare("INSERT INTO treasury (type, description, amount, balance_after, date, time, treasury_type) VALUES (?,?,?,?,?,?,?)");
insT.run('إيراد', 'فاتورة INV-1', 300, 1300, TODAY, '10:00:00', 'الخزينة');
insT.run('مصروف', 'كهربا', 50, 1250, TODAY, '11:00:00', 'الخزينة');
insT.run('إيراد', 'تحصيل', 120, 620, TODAY, '12:00:00', 'فودافون كاش');
insT.run('إيراد', 'تحصيل', 80, 380, TODAY, '12:30:00', 'إنستا باي');
db.prepare("INSERT INTO expense_types (name) VALUES ('كهربا')").run();
const et = db.prepare("SELECT id FROM expense_types WHERE name='كهربا'").get().id;
db.prepare("INSERT INTO expenses (type_id, type_name, amount, description, date, time) VALUES (?,?,?,?,?,?)").run(et, 'كهربا', 50, 'فاتورة الكهربا', TODAY, '11:00:00');
db.prepare("INSERT INTO advances (employee_id, amount, date, notes) VALUES (?,?,?,?)").run(t1, 100, TODAY, 'سلفة');
db.prepare("INSERT INTO returns (original_invoice_id, return_date, total_returned) VALUES (?,?,?)").run(invB, TODAY, 30);
db.prepare("INSERT INTO app_chat (customer_id, from_shop, body, created_at) VALUES (?,0,?,datetime('now'))").run(c1, 'الطلب خلص؟');

const server = http.createServer(createHandler(db, { ownerStatus: () => ({ cloud: { enabled: true, lastSyncAt: '2026-12-28 15:00:00', queued: 2 } }) }));
function call(method, path, body, headers) {
  return new Promise((ok2, no) => {
    const r = http.request({ port: server.address().port, path, method, headers: { 'Content-Type': 'application/json', ...(headers || {}) } },
      (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => ok2({ s: res.statusCode, j: (() => { try { return JSON.parse(d || '{}'); } catch (e) { return { raw: d }; } })() })); });
    r.on('error', no);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}
const auth = (tok, dev) => ({ Authorization: 'Bearer ' + tok, 'X-Device-Id': dev });

server.listen(0, async () => {
  try {
    // ─── الربط ───
    ok('من غير كود مفيش ربط', async () => {});
    assert.strictEqual((await call('POST', '/api/owner/pair', { token: 'nope', deviceId: 'dev-1' })).s, 401);

    // كود منتهي: كود جديد بيلغي اللي قبله، فالاختبار ده الأول.
    const expired = ownerApp.createPairToken(db);
    db.prepare("UPDATE app_sessions SET created_at = datetime('now','-20 minutes') WHERE token = ?").run(expired.token);
    assert.strictEqual((await call('POST', '/api/owner/pair', { token: expired.token, deviceId: 'dev-x' })).s, 401);

    const pair1 = ownerApp.createPairToken(db);
    ok('كود الربط بيطلع من المحل وبس، وصالح 15 دقيقة', () => {
      assert.ok(pair1.token && pair1.token.length > 20);
      assert.ok(Date.parse(pair1.expiresAt) > Date.now());
    });

    const claim = await call('POST', '/api/owner/pair', { token: pair1.token, deviceId: 'dev-1', deviceLabel: 'iPhone' });
    assert.strictEqual(claim.s, 200, JSON.stringify(claim.j));
    const ownerToken = claim.j.token;
    ok('الكود بيربط الموبايل وبيدي توكن', () => {
      assert.ok(ownerToken);
      const st = ownerApp.ownerStatus(db);
      assert.strictEqual(st.paired, true);
      assert.strictEqual(st.deviceLabel, 'iPhone');
    });
    ok('نفس الكود مايتستخدمش مرتين', async () => {});
    assert.strictEqual((await call('POST', '/api/owner/pair', { token: pair1.token, deviceId: 'dev-2' })).s, 401);

    // ─── الصلاحيات ───
    ok('من غير توكن: مفيش وصول', async () => {});
    assert.strictEqual((await call('GET', '/api/owner/home')).s, 401);

    const tailorInfo = v14.grantTailorAccess(db, t1);
    const tLogin = await call('POST', '/api/tailor/login', { code: tailorInfo.code, pin: tailorInfo.pin, deviceId: 'tw-1' });
    assert.strictEqual(tLogin.s, 200);
    const tailorToken = tLogin.j.token;
    ok('توكن الصنايعي مابيفتحش شاشات صاحب المحل', async () => {});
    assert.strictEqual((await call('GET', '/api/owner/home', null, auth(tailorToken, 'tw-1'))).s, 401);
    assert.strictEqual((await call('GET', '/api/owner/money', null, auth(tailorToken, 'tw-1'))).s, 401);

    const signup = await call('POST', '/api/customer/signup', { name: 'عميل', phone: '01000000009', password: '1234' });
    assert.strictEqual(signup.s, 200);
    const custToken = signup.j.token;
    ok('توكن العميل مابيفتحش شاشات صاحب المحل', async () => {});
    assert.strictEqual((await call('GET', '/api/owner/home', null, auth(custToken, 'c-1'))).s, 401);

    ok('توكن صاحب المحل مابيدخلش على شاشات الصنايعي ولا العميل', async () => {});
    assert.strictEqual((await call('GET', '/api/tailor/tasks', null, auth(ownerToken, 'dev-1'))).s, 401);
    assert.strictEqual((await call('GET', '/api/customer/orders', null, auth(ownerToken, 'dev-1'))).s, 401);

    ok('التوكن مربوط بالموبايل: موبايل تاني بيترفض', async () => {});
    assert.strictEqual((await call('GET', '/api/owner/home', null, auth(ownerToken, 'dev-999'))).s, 401);

    // ─── الأرقام ───
    const H = (await call('GET', '/api/owner/home', null, auth(ownerToken, 'dev-1'))).j;
    ok('الرئيسية: مبيعات النهاردة = صافي فواتير النهاردة', () => {
      // 300 + 500 + 200 + 400 + 150 + 100 — والمعلقة (INV-6) مش محسوبة
      assert.strictEqual(H.sales.total, 1650, 'sales ' + H.sales.total);
      assert.strictEqual(H.sales.count, 6, 'count ' + H.sales.count);
      assert.strictEqual(H.sales.paid, 1000);
      assert.strictEqual(H.sales.remaining, 650);
    });
    ok('الرئيسية: حالات الشغل', () => {
      assert.strictEqual(H.orders.received, 1, 'received');
      assert.strictEqual(H.orders.working, 4, 'working');   // B + G + H + E (شغل امبارح اللي لسه شغال)
      assert.strictEqual(H.orders.waiting, 1, 'waiting');
      assert.strictEqual(H.orders.overdue, 1, 'overdue');
      assert.strictEqual(H.orders.express, 1, 'express');
      assert.strictEqual(H.pendingPricing, 1, 'pricing');
      assert.strictEqual(H.unreadChats, 1, 'chats');
    });
    ok('الرئيسية: فلوس الدرج وفودافون وإنستا باي', () => {
      assert.strictEqual(H.treasury.drawer.today, 250);      // 300 - 50
      assert.strictEqual(H.treasury.drawer.balance, 1250);
      assert.strictEqual(H.treasury.vodafone.today, 120);
      assert.strictEqual(H.treasury.instapay.today, 80);
      assert.strictEqual(H.expenses, 50);
      assert.strictEqual(H.advances, 100);
      assert.strictEqual(H.returns, 30);
    });
    ok('الرئيسية: العملاء والصنايعية', () => {
      assert.strictEqual(H.customers.total, 3);   // عميلين + اللي اتسجل في الاختبار
      assert.strictEqual(H.tailorsWorking, 2);
    });

    const T = (await call('GET', '/api/owner/tailors', null, auth(ownerToken, 'dev-1'))).j;
    ok('الصنايعية: كل واحد وشغله', () => {
      const mah = T.find((x) => x.name === 'محمود');
      const sayed = T.find((x) => x.name === 'سيد');
      assert.ok(mah && sayed, 'tailors: ' + JSON.stringify(T.map((x) => x.name)));
      assert.strictEqual(mah.active, 4, 'محمود في إيده: ' + mah.active);      // INV-1 + INV-2 + INV-7 + INV-8
      assert.strictEqual(mah.doneToday, 1, 'محمود خلص: ' + mah.doneToday);    // INV-4
      assert.strictEqual(sayed.waiting, 1, 'سيد انتظار: ' + sayed.waiting);   // INV-3
      assert.strictEqual(mah.overdue, 1, 'محمود متأخر: ' + mah.overdue);      // INV-7
      assert.ok(mah.monthValue >= 900, 'قيمة شغل محمود: ' + mah.monthValue);  // A+B+D
      assert.ok(!T.some((x) => x.name === 'حسن'), 'الكاشير مش صنايعي');
    });

    const O = (await call('GET', '/api/owner/orders?status=waiting', null, auth(ownerToken, 'dev-1'))).j;
    ok('الشغل: فلتر الحالة', () => {
      assert.strictEqual(O.length, 1);
      assert.strictEqual(O[0].invoice_number, 'INV-3');
    });
    const OB = (await call('GET', '/api/owner/orders?status=active&tailor=' + t1, null, auth(ownerToken, 'dev-1'))).j;
    ok('الشغل: فلتر الصنايعي', () => {
      assert.ok(OB.length >= 2);
      assert.ok(OB.every((x) => x.tailor_id === t1), 'كلهم لمحمود');
      assert.ok(!OB.some((x) => x.invoice_number === 'INV-6'), 'المعلقة مش في قائمة الشغل');
    });
    const OV = (await call('GET', '/api/owner/orders?status=overdue', null, auth(ownerToken, 'dev-1'))).j;
    ok('الشغل: المتأخر', () => {
      assert.strictEqual(OV.length, 1);
      assert.strictEqual(OV[0].invoice_number, 'INV-7');
      assert.strictEqual(OV[0].is_overdue, true);
    });

    const IV = (await call('GET', '/api/owner/invoices?from=' + TODAY + '&to=' + TODAY, null, auth(ownerToken, 'dev-1'))).j;
    ok('الفواتير: الإجماليات', () => {
      assert.strictEqual(IV.totals.count, 7);
      assert.strictEqual(IV.totals.net, 1650);
    });
    const IVQ = (await call('GET', '/api/owner/invoices?from=' + TODAY + '&to=' + TODAY + '&q=' + encodeURIComponent('٠١٠٠٠٠٠٠٠٠١'), null, auth(ownerToken, 'dev-1'))).j;
    ok('الفواتير: بحث بتليفون بأرقام عربية', () => {
      assert.ok(IVQ.rows.length >= 1, 'rows ' + IVQ.rows.length);
      assert.ok(IVQ.rows.every((r) => r.customer_phone === '01000000001'));
    });

    const D = (await call('GET', '/api/owner/invoice?id=' + invB, null, auth(ownerToken, 'dev-1'))).j;
    ok('تفاصيل الفاتورة: بنودها وخياطها', () => {
      assert.strictEqual(D.invoice.invoice_number, 'INV-2');
      assert.strictEqual(D.invoice.tailor_name, 'محمود');
      assert.strictEqual(D.items.length, 2);
    });

    const C = (await call('GET', '/api/owner/customers?q=' + encodeURIComponent('منى'), null, auth(ownerToken, 'dev-1'))).j;
    ok('العملاء: بحث بالاسم والرصيد', () => {
      assert.strictEqual(C.rows.length, 1);
      assert.strictEqual(C.rows[0].name, 'منى سيد');
      assert.strictEqual(C.rows[0].orders, 1);
    });

    const M = (await call('GET', '/api/owner/money', null, auth(ownerToken, 'dev-1'))).j;
    ok('الفلوس: الدرج داخل وخارج وصافي', () => {
      assert.strictEqual(M.drawer.in, 300);
      assert.strictEqual(M.drawer.out, 50);
      assert.strictEqual(M.drawer.net, 250);
      assert.strictEqual(M.expenses.total, 50);
      assert.strictEqual(M.advances.total, 100);
      assert.strictEqual(M.unpaid.invoices, 4, 'فواتير عليها باقي: ' + M.unpaid.invoices);
    });

    const A = (await call('GET', '/api/owner/activity', null, auth(ownerToken, 'dev-1'))).j;
    ok('محتاج انتباهك: معلقة ورسايل ومتأخر', () => {
      assert.strictEqual(A.pendingPricing.length, 1);
      assert.strictEqual(A.pendingPricing[0].invoice_number, 'INV-6');
      assert.strictEqual(A.chats.length, 1);
      assert.strictEqual(A.chats[0].name, 'أحمد فتحي');
      assert.strictEqual(A.overdue.length, 1);
      assert.strictEqual(A.express.length, 1);
    });

    const ME = (await call('GET', '/api/owner/me', null, auth(ownerToken, 'dev-1'))).j;
    ok('الحساب: اسم المحل وحالة السحابة', () => {
      assert.strictEqual(ME.shop, 'محل الترزي');
      assert.strictEqual(ME.cloud.enabled, true);
      assert.ok(ME.build);
    });

    // ─── الصفحات ───
    const page = await new Promise((ok2) => http.get({ port: server.address().port, path: '/owner.html' }, (r) => { r.resume(); ok2(r.statusCode); }));
    assert.strictEqual(page, 200);
    for (const f of ['/owner.js', '/owner.css', '/manifest-owner.webmanifest', '/icon-owner-192.png', '/icon-owner-512.png', '/icon-owner-maskable.png', '/apple-owner.png']) {
      const code = await new Promise((ok2) => http.get({ port: server.address().port, path: f }, (r) => { r.resume(); ok2(r.statusCode); }));
      assert.strictEqual(code, 200, f);
    }
    ok('صفحة التطبيق وملفاته بتتقدم من سيرفر المحل', () => {});

    // ─── فك الربط ───
    const unp = await call('POST', '/api/owner/unpair', {}, auth(ownerToken, 'dev-1'));
    assert.strictEqual(unp.s, 200);
    ok('فك الربط بيقفل الموبايل فوراً', async () => {});
    assert.strictEqual((await call('GET', '/api/owner/home', null, auth(ownerToken, 'dev-1'))).s, 401);
    assert.strictEqual(ownerApp.ownerStatus(db).paired, false);

    // ─── ربط موبايل جديد بعد الفك ───
    const pair2 = ownerApp.createPairToken(db);
    const claim2 = await call('POST', '/api/owner/pair', { token: pair2.token, deviceId: 'dev-2', deviceLabel: 'Android' });
    assert.strictEqual(claim2.s, 200);
    assert.strictEqual((await call('GET', '/api/owner/home', null, auth(claim2.j.token, 'dev-2'))).s, 200);
    ok('موبايل جديد يربط بعد الفك', () => {});

    console.log('\nALL OK (' + pass + ' checks)');
    server.close();
  } catch (e) {
    console.error('FAIL:', e.message);
    console.error(e.stack.split('\n').slice(0, 6).join('\n'));
    server.close();
    process.exit(1);
  }
});
