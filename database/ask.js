'use strict';
// ─── اسأل نظامك ──────────────────────────────────────────────────────────────
// Questions in Egyptian Arabic, answered from the shop's own database.
//
// Every number here comes from a real SQL statement against the shop's live
// el-tarzy.db - nothing is hard-coded and nothing is estimated. Each answer
// carries the words it was understood as and the exact statement behind it, so
// the owner can see why the number is what it is.
//
// Read-only by construction: the only thing this file can do with the database
// is prepare a SELECT and read rows. No INSERT, no UPDATE, no DELETE, no schema
// change, no writes to the shop's data.
//
// Offline: no internet, no API key, no external service. The matching is a set
// of Arabic keyword rules, run on the shop's PC.

const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

// ─── الحالات اللي بيستخدمها البرنامج فعلاً ───────────────────────────────────
// «في انتظار الاستلام» هي الحالة الجديدة، و«جاهز للاستلام» لسه موجودة في
// داتابيزات قديمة، و«جديدة» في نسخ أقدم. كلهم معناهم واحد: مستني العميل.
const READY_STATUSES = ['في انتظار الاستلام', 'جاهز للاستلام', 'جديدة'];
const DONE_STATUS = 'تم التسليم';
const WORK_STATUSES = ['تحت الشغل', 'استلام الطلب', 'قيد التنفيذ'];

// ─── أدوات ───────────────────────────────────────────────────────────────────

function pad(n) { return (n < 10 ? '0' : '') + n; }

// التواريخ في البرنامج محفوظة نص «سنة-شهر-يوم» بتوقيت جهاز المحل، فبنحسب
// «النهاردة» بنفس التوقيت مش بتوقيت جرينتش.
function isoDay(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

function arDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso || '');
  return parseInt(m[3], 10) + ' ' + MONTHS_AR[parseInt(m[2], 10) - 1];
}

function money(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function invWord(n) {
  if (n === 1) return 'فاتورة واحدة';
  if (n === 2) return 'فاتورتين';
  if (n >= 3 && n <= 10) return n + ' فواتير';
  return n + ' فاتورة';
}
function custWord(n) {
  if (n === 1) return 'عميل واحد';
  if (n === 2) return 'عميلين';
  if (n >= 3 && n <= 10) return n + ' عملاء';
  return n + ' عميل';
}
function dayWord(n) {
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومين';
  if (n >= 3 && n <= 10) return n + ' أيام';
  return n + ' يوم';
}
function tailorWord(n) {
  if (n === 1) return 'خياط واحد';
  if (n === 2) return 'خياطين';
  return n + ' خياطين';
}
function advWord(n) {
  if (n === 1) return 'سلفة واحدة';
  if (n === 2) return 'سلفتين';
  if (n >= 3 && n <= 10) return n + ' سلف';
  return n + ' سلفة';
}
function empWord(n) {
  if (n === 1) return 'موظف واحد';
  if (n === 2) return 'موظفين';
  if (n >= 3 && n <= 10) return n + ' موظفين';
  return n + ' موظف';
}
function ordWord(n) {
  if (n === 1) return 'أوردر واحد';
  if (n === 2) return 'أوردرين';
  if (n >= 3 && n <= 10) return n + ' أوردرات';
  return n + ' أوردر';
}

// بنعرض الاستعلام بالأرقام اللي اتشغلت فعلاً بدل علامات الاستفهام، عشان اللي
// بيقرأ يشوف نفس الحاجة اللي الداتابيز نفذتها بالظبط.
function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  return "'" + String(v).replace(/'/g, "''") + "'";
}

function showSql(sql, params) {
  let i = 0;
  return String(sql).replace(/\?/g, () => lit((params || [])[i++]));
}

// القراءة بس: أي حاجة مش SELECT بترفض.
function q(db, sql, params) {
  if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error('ASK_READ_ONLY: القراءة بس');
  return db.prepare(sql).all(...(params || []));
}

function q1(db, sql, params) {
  const rows = q(db, sql, params);
  return rows.length ? rows[0] : null;
}

// ─── فهم السؤال ──────────────────────────────────────────────────────────────

function norm(s) {
  s = String(s || '');
  s = s.replace(/[\u064B-\u0652\u0640]/g, '');   // تشكيل وتطويل
  s = s.replace(/[أإآٱ]/g, 'ا');
  s = s.replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  s = s.replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));  // أرقام عربية
  s = s.replace(/[؟?!.,،;:"'’“”«»]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

// الأخطاء المطبعية الشائعة في الكيبورد العربي: «كام» بتتكتب «كاام»، و«اوردر»
// «اوورد». بنطوي الحروف المكررة في كلمة للبحث بس (مش للعرض).
function fold(s) {
  return norm(s).replace(/(\p{L})\1+/gu, '$1');
}

const PERIODS = [
  ['lastmonth', [/الشهر اللي فات/, /الشهر الي فات/, /الشهر الماضي/, /شهر اللي فات/, /شهر الي فات/, /الشهرالسابق/]],
  ['yesterday', [/امبارح/, /\bامس\b/, /البارح/, /امس/, /يوم امس/]],
  ['last30', [/اخر 30/, /اخر تلاتين/, /اخر ثلاثين/, /30 يوم/]],
  ['week', [/الاسبوع/, /اخر 7/, /اخر سبع/, /7 ايام/, /اخر اسبوع/, /هذا الاسبوع/]],
  ['year', [/السنه/, /العام/, /هذي السنه/]],
  ['all', [/من الاول/, /كل الفتره/, /كل الفترات/, /من زمان/, /اجمالي عام/, /من يوم ما فتحنا/]],
  ['month', [/الشهر/, /شهر/]],
  ['today', [/النهارده/, /النهاردة/, /\bاليوم\b/, /دلوقتي/, /حالا/, /اليوم ده/]]
];

const PERIOD_LABEL = {
  today: 'النهاردة', yesterday: 'امبارح', week: 'آخر 7 أيام', last30: 'آخر 30 يوم',
  month: 'الشهر ده', lastmonth: 'الشهر اللي فات', year: 'السنة دي', all: 'من الأول'
};

function periodRange(period, today) {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (period === 'yesterday') {
    const d = new Date(t); d.setDate(d.getDate() - 1);
    return [isoDay(d), isoDay(d)];
  }
  if (period === 'week') {
    const d = new Date(t); d.setDate(d.getDate() - 6);
    return [isoDay(d), isoDay(t)];
  }
  if (period === 'last30') {
    const d = new Date(t); d.setDate(d.getDate() - 29);
    return [isoDay(d), isoDay(t)];
  }
  if (period === 'month') {
    return [isoDay(new Date(t.getFullYear(), t.getMonth(), 1)), isoDay(t)];
  }
  if (period === 'lastmonth') {
    const lo = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    const hi = new Date(t.getFullYear(), t.getMonth(), 0);
    return [isoDay(lo), isoDay(hi)];
  }
  if (period === 'year') {
    return [isoDay(new Date(t.getFullYear(), 0, 1)), isoDay(t)];
  }
  if (period === 'all') {
    return ['1900-01-01', isoDay(t)];
  }
  return [isoDay(t), isoDay(t)];
}

function monthKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); }

function spanText(lo, hi, count) {
  if (lo === hi) return 'من ' + invWord(count) + ' بتاريخ ' + arDate(lo);
  if (String(lo).slice(0, 4) === '1900') return 'من ' + invWord(count) + ' من أول ما بدأت لـ ' + arDate(hi);
  return 'من ' + invWord(count) + ' من ' + arDate(lo) + ' لـ ' + arDate(hi);
}

function rangeLabel(lo, hi) {
  if (lo === hi) return arDate(lo);
  if (String(lo).slice(0, 4) === '1900') return 'من الأول لـ ' + arDate(hi);
  return 'من ' + arDate(lo) + ' لـ ' + arDate(hi);
}

// ─── شكل الإجابة ─────────────────────────────────────────────────────────────
function pack(o) {
  return {
    intent: o.intent || '',
    kind: o.kind || 'num',
    understood: o.understood,
    title: o.title,
    value: o.value,
    unit: o.unit || '',
    caption: o.caption || '',
    rows: (o.rows || []).map(r => ({ label: r[0], value: r[1], sub: r[2] || '' })),
    sql: o.sql || '',
    followups: o.followups || []
  };
}

function emptyAnswer(o) {
  return pack(Object.assign({ kind: 'name', value: 'مفيش' }, o));
}

// ─── مين المقصود في السؤال ───────────────────────────────────────────────────
// لو السؤال فيه اسم خياط أو عميل أو صنف موجود في الداتابيز، الإجابة بتتحسب
// عليه. الاسم لازم يتطابق كامل (مش «محمد» لو فيه عشرة محمدين).
// الأسماء بتتقري مرة كل دقيقة بدل ما تتقري مع كل سؤال (محل فيه آلاف العملاء)
let NAMES_CACHE = null;
let NAMES_AT = 0;

function loadNames(db, force) {
  const now = Date.now();
  if (!force && NAMES_CACHE && now - NAMES_AT < 60000) return NAMES_CACHE;
  const out = { employees: [], customers: [], services: [] };
  try {
    out.employees = db.prepare('SELECT id, name FROM employees').all()
      .map(r => ({ id: r.id, name: r.name, key: fold(r.name) }))
      .filter(r => r.key && r.key.length >= 4);
  } catch (e) {}
  try {
    out.customers = db.prepare('SELECT id, name FROM customers LIMIT 5000').all()
      .map(r => ({ id: r.id, name: r.name, key: fold(r.name) }))
      .filter(r => r.key && r.key.length >= 4);
  } catch (e) {}
  try {
    out.services = db.prepare('SELECT id, name, sell_price FROM services').all()
      .map(r => ({ id: r.id, name: r.name, price: r.sell_price, key: fold(r.name) }))
      .filter(r => r.key && r.key.length >= 4);
  } catch (e) {}
  NAMES_CACHE = out;
  NAMES_AT = now;
  return out;
}

// الأسماء اللي بتتكرر (محمد، أحمد) مش بنطابقها لوحدها: لازم الاسم يبقى مميز.
function uniqueByKey(list) {
  const seen = {};
  list.forEach(r => { seen[r.key] = (seen[r.key] || 0) + 1; });
  return list.filter(r => seen[r.key] === 1);
}

function findEntity(db, tokens) {
  const names = loadNames(db);
  const hits = [];
  const scan = (list, type) => {
    for (const r of uniqueByKey(list)) {
      const keyTokens = r.key.split(' ').filter(Boolean);
      if (!keyTokens.length) continue;
      if (keyTokens.length === 1 && keyTokens[0].length < 4) continue;
      for (let i = 0; i + keyTokens.length <= tokens.length; i++) {
        let ok = true;
        for (let j = 0; j < keyTokens.length; j++) {
          if (!tokEq(tokens[i + j], keyTokens[j], false)) { ok = false; break; }
        }
        if (ok) { hits.push({ type, row: r, len: r.key.length }); break; }
      }
    }
  };
  scan(names.employees, 'employee');
  scan(names.customers, 'customer');
  scan(names.services, 'service');
  if (!hits.length) return null;
  hits.sort((a, b) => b.len - a.len);
  const best = hits[0];
  // نفس الاسم في جدولين: بنرجّح اللي السؤال بيقول نوعه
  if (hits.length > 1 && hits[0].len === hits[1].len && hits[0].type !== hits[1].type) {
    const nq = tokens.join(' ');
    if (/خياط|صنايعي|موظف|شغل|راتب|سلفه|حضور/.test(nq)) {
      const emp = hits.find(h => h.type === 'employee');
      if (emp) return emp;
    }
    if (/عميل|عمله|حساب|فواتير/.test(nq)) {
      const c = hits.find(h => h.type === 'customer');
      if (c) return c;
    }
  }
  return best;
}

// «أكبر 5 عملاء» و«أعلى 3 مصاريف»: الرقم اللي في السؤال هو عدد الصفوف.
function readLimit(nq) {
  const m = nq.match(/(?:اكبر|اكتر|اعلي|اول|اخر|افضل|احسن)\s+(\d{1,2})/);
  if (m) return Math.max(1, Math.min(20, parseInt(m[1], 10)));
  const m2 = nq.match(/(\d{1,2})\s*(?:عملاء|عملاء|خياطين|فواتير|اوردرات|مصاريف|اصناف|موظفين)/);
  if (m2) return Math.max(1, Math.min(20, parseInt(m2[1], 10)));
  return 5;
}

// ─── إجابات الفلوس والحسابات ─────────────────────────────────────────────────

function hSales(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COUNT(*) AS orders, COALESCE(SUM(net_total),0) AS total
  FROM invoices
 WHERE invoice_date BETWEEN ? AND ? AND COALESCE(is_returned,0) = 0`;
  const params = [lo, hi];
  const head = q1(db, sql, params) || { orders: 0, total: 0 };
  const rows = [['عدد الأوردرات', head.orders + ' أوردر']];
  if (head.orders) rows.push(['متوسط الأوردر', money(head.total / head.orders) + ' ج']);

  const top = q1(db, `SELECT c.name AS name, i.net_total AS total
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.invoice_date BETWEEN ? AND ? AND COALESCE(i.is_returned,0) = 0
 ORDER BY i.net_total DESC LIMIT 1`, params);
  if (top) rows.push(['أكبر أوردر', money(top.total) + ' ج', top.name || 'عميل نقدي']);

  const due = q1(db, `SELECT COALESCE(SUM(remaining),0) AS r FROM invoices
 WHERE invoice_date BETWEEN ? AND ? AND COALESCE(is_returned,0) = 0
   AND COALESCE(is_held,0) = 0 AND remaining > 0`, params);
  if (due && Number(due.r) > 0) rows.push(['لسه متبقي منها', money(due.r) + ' ج']);

  const paid = q1(db, `SELECT COALESCE(SUM(amount_paid),0) AS p FROM invoices
 WHERE invoice_date BETWEEN ? AND ? AND COALESCE(is_returned,0) = 0`, params);
  if (paid) rows.push(['المدفوع منها', money(paid.p) + ' ج']);

  return pack({
    understood: 'مبيعات ' + PERIOD_LABEL[ctx.period],
    title: 'مبيعات ' + PERIOD_LABEL[ctx.period],
    value: money(head.total), unit: 'ج',
    caption: head.orders ? spanText(lo, hi, head.orders) : 'مفيش فواتير في الفترة دي',
    rows, sql: showSql(sql, params),
    followups: ['مين عنده فلوس عندنا؟', 'كام مصاريف النهاردة؟', 'صافي النهاردة كام؟']
  });
}

function hOrders(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT status, COUNT(*) AS n
  FROM invoices WHERE invoice_date BETWEEN ? AND ?
 GROUP BY status ORDER BY n DESC, status ASC`;
  const params = [lo, hi];
  const rows = q(db, sql, params);
  const total = rows.reduce((a, r) => a + Number(r.n || 0), 0);
  return pack({
    understood: 'أوردرات ' + PERIOD_LABEL[ctx.period],
    title: 'أوردرات ' + PERIOD_LABEL[ctx.period],
    value: String(total), unit: 'أوردر',
    caption: 'موزعة على الحالات كده',
    rows: rows.map(r => [r.status || 'بدون حالة', r.n + ' أوردر']),
    sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟', 'كام أوردر تحت الشغل؟']
  });
}

function hNet(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT
  (SELECT COALESCE(SUM(amount_paid),0) FROM invoices
    WHERE invoice_date BETWEEN ? AND ? AND COALESCE(is_returned,0) = 0) AS paid,
  (SELECT COALESCE(SUM(amount),0) FROM revenues WHERE date BETWEEN ? AND ?) AS revenue,
  (SELECT COALESCE(SUM(amount),0) FROM expenses WHERE date BETWEEN ? AND ?) AS expenses,
  (SELECT COALESCE(SUM(total_returned),0) FROM returns WHERE return_date BETWEEN ? AND ?) AS returns,
  (SELECT COALESCE(SUM(amount),0) FROM advances WHERE date BETWEEN ? AND ?) AS advances,
  (SELECT COALESCE(SUM(net_salary),0) FROM salary_payments WHERE paid_date BETWEEN ? AND ?) AS salaries`;
  const params = [lo, hi, lo, hi, lo, hi, lo, hi, lo, hi, lo, hi];
  const r = q1(db, sql, params) || {};
  const inc = Number(r.paid || 0) + Number(r.revenue || 0);
  const exp = Number(r.expenses || 0) + Number(r.returns || 0);
  const adv = Number(r.advances || 0) + Number(r.salaries || 0);
  return pack({
    understood: 'صافي ' + PERIOD_LABEL[ctx.period],
    title: 'صافي ' + PERIOD_LABEL[ctx.period],
    value: money(inc - exp - adv), unit: 'ج',
    caption: 'الدخل ناقص المصاريف والسلف — نفس حساب تقرير اليوم',
    rows: [
      ['الدخل (المدفوع + إيرادات)', money(inc) + ' ج'],
      ['المصاريف والمرتجعات', money(exp) + ' ج'],
      ['السلف والمرتبات', money(adv) + ' ج']
    ],
    sql: showSql(sql, params),
    followups: ['كام مصاريف النهاردة؟', 'قائمة الدخل الشهر ده', 'رصيد الخزينة كام؟']
  });
}

function hExpenses(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS n
  FROM expenses WHERE date BETWEEN ? AND ?`;
  const params = [lo, hi];
  const head = q1(db, sql, params) || { total: 0, n: 0 };
  const cats = q(db, `SELECT type_name AS cat, SUM(amount) AS a, COUNT(*) AS n
  FROM expenses WHERE date BETWEEN ? AND ?
 GROUP BY type_name ORDER BY a DESC LIMIT ?`, [lo, hi, ctx.limit]);
  return pack({
    understood: 'مصاريف ' + PERIOD_LABEL[ctx.period],
    title: 'مصاريف ' + PERIOD_LABEL[ctx.period],
    value: money(head.total), unit: 'ج',
    caption: head.n ? head.n + ' حركة مصروف' : 'مفيش مصاريف في الفترة دي',
    rows: cats.map(c => [c.cat || 'مصروف', money(c.a) + ' ج', c.n + ' حركة']),
    sql: showSql(sql, params),
    followups: ['أعلى أنواع المصروفات الشهر ده', 'صافي النهاردة كام؟', 'كام إيرادات الشهر ده؟']
  });
}

function hExpensesTop(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT type_name AS cat, SUM(amount) AS a, COUNT(*) AS n
  FROM expenses WHERE date BETWEEN ? AND ?
 GROUP BY type_name ORDER BY a DESC LIMIT ?`;
  const params = [lo, hi, ctx.limit];
  const rows = q(db, sql, params);
  const total = q1(db, 'SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE date BETWEEN ? AND ?', [lo, hi]);
  return pack({
    kind: rows.length ? 'num' : 'name',
    understood: 'أعلى أنواع المصروفات ' + PERIOD_LABEL[ctx.period],
    title: 'أعلى أنواع المصروفات ' + PERIOD_LABEL[ctx.period],
    value: rows.length ? money(rows[0].a) : 'مفيش', unit: rows.length ? 'ج' : '',
    caption: rows.length ? (rows[0].cat || '') + ' — أعلى نوع، والإجمالي ' + money(total.t) + ' ج' : 'مفيش مصاريف في الفترة دي',
    rows: rows.map(r => [r.cat || 'مصروف', money(r.a) + ' ج', r.n + ' حركة']),
    sql: showSql(sql, params),
    followups: ['كام مصاريف النهاردة؟', 'صافي النهاردة كام؟']
  });
}

function hRevenues(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS n
  FROM revenues WHERE date BETWEEN ? AND ?`;
  const params = [lo, hi];
  const head = q1(db, sql, params) || { total: 0, n: 0 };
  const rows = q(db, `SELECT description, amount, date FROM revenues
  WHERE date BETWEEN ? AND ? ORDER BY date DESC LIMIT ?`, [lo, hi, ctx.limit]);
  return pack({
    understood: 'إيرادات ' + PERIOD_LABEL[ctx.period],
    title: 'إيرادات ' + PERIOD_LABEL[ctx.period],
    value: money(head.total), unit: 'ج',
    caption: head.n ? head.n + ' حركة إيراد' : 'مفيش إيرادات في الفترة دي',
    rows: rows.map(r => [r.description || 'إيراد', money(r.amount) + ' ج', arDate(r.date)]),
    sql: showSql(sql, params),
    followups: ['صافي النهاردة كام؟', 'كام مصاريف النهاردة؟']
  });
}

// قائمة الدخل: نفس حساب شاشة التقارير (مبيعات + إيرادات − تكلفة + مرتجعات +
// مصاريف + مرتبات).
function hIncome(db, ctx) {
  // قائمة الدخل في البرنامج شهرية، فلو مفيش فترة في السؤال بنحسب الشهر
  let period = ctx.period;
  if (period === 'today' || period === 'yesterday') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const sql = `SELECT
  (SELECT COALESCE(SUM(net_total),0) FROM invoices
    WHERE invoice_date BETWEEN ? AND ? AND COALESCE(is_returned,0) = 0) AS sales,
  (SELECT COALESCE(SUM(amount),0) FROM revenues WHERE date BETWEEN ? AND ?) AS other_rev,
  (SELECT COALESCE(SUM(ii.quantity * s.cost_price),0)
     FROM invoice_items ii
     JOIN invoices i ON ii.invoice_id = i.id
     LEFT JOIN services s ON ii.service_id = s.id
    WHERE i.invoice_date BETWEEN ? AND ?) AS cogs,
  (SELECT COALESCE(SUM(total_returned),0) FROM returns WHERE return_date BETWEEN ? AND ?) AS returns,
  (SELECT COALESCE(SUM(amount),0) FROM expenses WHERE date BETWEEN ? AND ?) AS expenses,
  (SELECT COALESCE(SUM(net_salary),0) FROM salary_payments WHERE paid_date BETWEEN ? AND ?) AS salaries`;
  const params = [lo, hi, lo, hi, lo, hi, lo, hi, lo, hi, lo, hi];
  const r = q1(db, sql, params) || {};
  const rev = Number(r.sales || 0) + Number(r.other_rev || 0);
  const exp = Number(r.cogs || 0) + Number(r.returns || 0) + Number(r.expenses || 0) + Number(r.salaries || 0);
  return pack({
    understood: 'قائمة الدخل ' + PERIOD_LABEL[period],
    title: 'الأرباح ' + PERIOD_LABEL[period],
    value: money(rev - exp), unit: 'ج',
    caption: 'الإيراد ناقص التكلفة والمصاريف — نفس حساب قائمة الدخل',
    rows: [
      ['المبيعات', money(r.sales) + ' ج'],
      ['إيرادات أخرى', money(r.other_rev) + ' ج'],
      ['تكلفة الأصناف', money(r.cogs) + ' ج'],
      ['المرتجعات', money(r.returns) + ' ج'],
      ['المصاريف', money(r.expenses) + ' ج'],
      ['المرتبات المدفوعة', money(r.salaries) + ' ج']
    ],
    sql: showSql(sql, params),
    followups: ['صافي النهاردة كام؟', 'كام مصاريف الشهر ده؟']
  });
}

function hTreasury(db, ctx) {
  const sql = `SELECT treasury_type, COALESCE(SUM(CASE WHEN type = 'إيراد' THEN amount ELSE -amount END),0) AS bal
  FROM treasury GROUP BY treasury_type ORDER BY bal DESC`;
  const rows = q(db, sql, []);
  const wanted = /فودافون|فودا/.test(ctx.nq) ? 'فودافون كاش'
    : /انستا|insta/.test(ctx.nq) ? 'إنستا باي'
      : /بنك|البنك/.test(ctx.nq) ? 'البنك'
        : /درج|خزنه|خزينه|كاش/.test(ctx.nq) ? 'الخزينة' : null;
  const pick = wanted ? rows.find(r => r.treasury_type === wanted) : null;
  const today = q1(db, `SELECT COALESCE(SUM(CASE WHEN type = 'إيراد' THEN amount ELSE -amount END),0) AS d
  FROM treasury WHERE date = ?${wanted ? ' AND treasury_type = ?' : ''}`,
  wanted ? [isoDay(ctx.today), wanted] : [isoDay(ctx.today)]);
  const total = rows.reduce((a, r) => a + Number(r.bal || 0), 0);
  const shown = pick ? Number(pick.bal || 0) : total;
  return pack({
    kind: 'num',
    understood: 'رصيد ' + (wanted || 'الخزائن'),
    title: 'رصيد ' + (wanted || 'الخزائن') + ' دلوقتي',
    value: money(shown), unit: 'ج',
    caption: 'حركة النهاردة ' + (Number(today && today.d) >= 0 ? '+' : '') + money(today && today.d) + ' ج',
    rows: rows.map(r => [r.treasury_type || 'خزنة', money(r.bal) + ' ج']),
    sql: showSql(sql, []),
    followups: ['حركة الخزينة النهاردة', 'صافي النهاردة كام؟']
  });
}

function hAdvances(db, ctx) {
  let period = ctx.period;
  if (period === 'today' || period === 'yesterday') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const byEmp = ctx.entity && ctx.entity.type === 'employee';
  const sql = `SELECT e.name AS name, SUM(a.amount) AS v, COUNT(*) AS n
  FROM advances a JOIN employees e ON e.id = a.employee_id
 WHERE a.date BETWEEN ? AND ?${byEmp ? ' AND a.employee_id = ?' : ''}
 GROUP BY e.id ORDER BY v DESC`;
  const params = byEmp ? [lo, hi, ctx.entity.row.id] : [lo, hi];
  const rows = q(db, sql, params);
  const total = rows.reduce((a, r) => a + Number(r.v || 0), 0);
  return pack({
    understood: 'سلف الموظفين ' + PERIOD_LABEL[period],
    title: 'سلف الموظفين ' + PERIOD_LABEL[period],
    value: money(total), unit: 'ج',
    caption: advWord(rows.reduce((a, r) => a + Number(r.n || 0), 0)) + ' في ' + PERIOD_LABEL[period],
    rows: rows.map(r => [r.name, money(r.v) + ' ج', advWord(r.n)]),
    sql: showSql(sql, params),
    followups: ['الخصومات الشهر ده', 'حسابات الرواتب الشهر ده']
  });
}

function hDeductions(db, ctx) {
  const [lo, hi] = periodRange(ctx.period === 'today' ? 'month' : ctx.period, ctx.today);
  const byEmp = ctx.entity && ctx.entity.type === 'employee';
  const sql = `SELECT e.name AS name, SUM(d.amount) AS v, COUNT(*) AS n
  FROM deductions d JOIN employees e ON e.id = d.employee_id
 WHERE d.date BETWEEN ? AND ?${byEmp ? ' AND d.employee_id = ?' : ''}
 GROUP BY e.id ORDER BY v DESC`;
  const params = byEmp ? [lo, hi, ctx.entity.row.id] : [lo, hi];
  const rows = q(db, sql, params);
  const total = rows.reduce((a, r) => a + Number(r.v || 0), 0);
  return pack({
    understood: 'الخصومات',
    title: 'خصومات الموظفين',
    value: money(total), unit: 'ج',
    caption: rows.length ? 'على ' + empWord(rows.length) + ' — ' + rangeLabel(lo, hi) : 'مفيش خصومات في الفترة دي',
    rows: rows.map(r => [r.name, money(r.v) + ' ج', r.n + ' خصم']),
    sql: showSql(sql, params),
    followups: ['الحوافز الشهر ده', 'حسابات الرواتب الشهر ده']
  });
}

function hIncentives(db, ctx) {
  const [lo, hi] = periodRange(ctx.period === 'today' ? 'month' : ctx.period, ctx.today);
  const byEmp = ctx.entity && ctx.entity.type === 'employee';
  const sql = `SELECT e.name AS name, SUM(i.amount) AS v, COUNT(*) AS n
  FROM incentives i JOIN employees e ON e.id = i.employee_id
 WHERE i.date BETWEEN ? AND ?${byEmp ? ' AND i.employee_id = ?' : ''}
 GROUP BY e.id ORDER BY v DESC`;
  const params = byEmp ? [lo, hi, ctx.entity.row.id] : [lo, hi];
  const rows = q(db, sql, params);
  const total = rows.reduce((a, r) => a + Number(r.v || 0), 0);
  return pack({
    understood: 'الحوافز',
    title: 'حوافز الموظفين',
    value: money(total), unit: 'ج',
    caption: rows.length ? 'لـ ' + empWord(rows.length) + ' — ' + rangeLabel(lo, hi) : 'مفيش حوافز في الفترة دي',
    rows: rows.map(r => [r.name, money(r.v) + ' ج', r.n + ' حافز']),
    sql: showSql(sql, params),
    followups: ['الخصومات الشهر ده', 'حسابات الرواتب الشهر ده']
  });
}

function hSalaries(db, ctx) {
  const month = monthKey(ctx.today);
  const sql = `SELECT COALESCE(SUM(net_salary),0) AS paid, COUNT(*) AS n
  FROM salary_payments WHERE month = ?`;
  const params = [month];
  const head = q1(db, sql, params) || { paid: 0, n: 0 };
  const paidList = q(db, `SELECT e.name AS name, s.net_salary AS v
  FROM salary_payments s JOIN employees e ON e.id = s.employee_id
 WHERE s.month = ? ORDER BY s.net_salary DESC LIMIT ?`, [month, ctx.limit]);
  const due = q1(db, `SELECT COUNT(*) AS n, COALESCE(SUM(e.monthly_salary),0) AS v
  FROM employees e
 WHERE e.is_active = 1 AND COALESCE(e.monthly_salary,0) > 0
   AND e.id NOT IN (SELECT employee_id FROM salary_payments WHERE month = ?)`, [month]);
  return pack({
    understood: 'مرتبات شهر ' + MONTHS_AR[ctx.today.getMonth()],
    title: 'حسابات الرواتب — ' + MONTHS_AR[ctx.today.getMonth()],
    value: money(head.paid), unit: 'ج',
    caption: 'اتصرف لـ ' + empWord(head.n) + ' من إجمالي المستحق',
    rows: paidList.map(r => [r.name, money(r.v) + ' ج', 'اتصرف'])
      .concat(due && due.n ? [['لسه ما استلموش', money(due.v) + ' ج', empWord(due.n)]] : []),
    sql: showSql(sql, params),
    followups: ['السلف الشهر ده كام؟', 'الخصومات الشهر ده']
  });
}

function hReceivables(db, ctx) {
  const byCust = ctx.entity && ctx.entity.type === 'customer';
  const sql = `SELECT c.name AS name, SUM(i.remaining) AS bal, COUNT(*) AS n
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.remaining > 0 AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0${byCust ? ' AND i.customer_id = ?' : ''}
 GROUP BY c.id ORDER BY bal DESC`;
  const params = byCust ? [ctx.entity.row.id] : [];
  const all = q(db, sql, params);
  const total = all.reduce((a, r) => a + Number(r.bal || 0), 0);
  const out = all.slice(0, ctx.limit).map(r => [r.name || 'عميل نقدي', money(r.bal) + ' ج', invWord(r.n)]);
  if (all.length > ctx.limit) {
    const rest = all.slice(ctx.limit).reduce((a, r) => a + Number(r.bal || 0), 0);
    out.push(['و' + (all.length - ctx.limit) + ' عميل غيرهم', money(rest) + ' ج']);
  }
  return pack({
    understood: byCust ? 'فلوس ' + ctx.entity.row.name : 'فلوس العملاء اللي عندنا',
    title: 'فلوس عند العملاء',
    value: money(total), unit: 'ج',
    caption: 'عند ' + custWord(all.length),
    rows: out, sql: showSql(sql, params),
    followups: ['مين أحسن عميل الشهر ده؟', 'مين عنده أكتر فلوس؟']
  });
}

function hTopCustomer(db, ctx) {
  let period = ctx.period;
  if (period === 'today' || period === 'yesterday') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const sql = `SELECT c.name AS name, COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS v
  FROM invoices i JOIN customers c ON c.id = i.customer_id
 WHERE i.invoice_date BETWEEN ? AND ? AND COALESCE(i.is_returned,0) = 0
 GROUP BY c.id ORDER BY v DESC LIMIT ?`;
  const params = [lo, hi, ctx.limit];
  const rows = q(db, sql, params);
  if (!rows.length) {
    return emptyAnswer({
      understood: 'أحسن عميل ' + PERIOD_LABEL[period],
      title: 'أحسن عميل ' + PERIOD_LABEL[period],
      caption: 'مفيش فواتير في الفترة دي',
      sql: showSql(sql, params),
      followups: ['كام مبيعات النهاردة؟', 'كام عميل عندنا؟']
    });
  }
  const best = rows[0];
  const out = [
    ['إجمالي اللي اتحسب', money(best.v) + ' ج'],
    ['عدد الأوردرات', best.n + ' أوردر']
  ];
  rows.slice(1).forEach(r => out.push([r.name, money(r.v) + ' ج', r.n + ' أوردر']));
  return pack({
    kind: 'name',
    understood: 'أحسن عميل ' + PERIOD_LABEL[period],
    title: 'أحسن عميل ' + PERIOD_LABEL[period],
    value: best.name, unit: '',
    caption: 'أكتر عميل صرف عندنا — ' + rangeLabel(lo, hi),
    rows: out, sql: showSql(sql, params),
    followups: ['مين عنده فلوس عندنا؟', 'كام عميل عندنا؟']
  });
}

function hCustomers(db, ctx) {
  const today = isoDay(ctx.today);
  const monthStart = isoDay(new Date(ctx.today.getFullYear(), ctx.today.getMonth(), 1));
  const since = new Date(ctx.today); since.setDate(since.getDate() - 30);
  const sinceIso = isoDay(since);
  const sql = `SELECT
  (SELECT COUNT(*) FROM customers) AS total,
  (SELECT COUNT(*) FROM customers WHERE date(created_at) >= date(?)) AS fresh,
  (SELECT COUNT(DISTINCT customer_id) FROM invoices
    WHERE invoice_date >= ? AND COALESCE(is_returned,0) = 0) AS busy`;
  const params = [monthStart, sinceIso];
  const r = q1(db, sql, params) || { total: 0, fresh: 0, busy: 0 };
  return pack({
    understood: 'عدد العملاء',
    title: 'عملاء المحل',
    value: String(r.total), unit: 'عميل',
    caption: 'في داتابيز المحل (' + arDate(today) + ')',
    rows: [
      ['عملاء جداد الشهر ده', custWord(r.fresh)],
      ['اتعاملوا معانا آخر 30 يوم', custWord(r.busy)]
    ],
    sql: showSql(sql, params),
    followups: ['مين أحسن عميل الشهر ده؟', 'مين عنده فلوس عندنا؟']
  });
}

// كشف حساب عميل بالاسم: فلوسه، أوردراته، وآخر أوردر
function hCustomerLookup(db, ctx) {
  const c = ctx.entity && ctx.entity.type === 'customer' ? ctx.entity.row : null;
  if (!c) {
    const rows = q(db, `SELECT c.name, c.phone, COALESCE(SUM(i.remaining),0) AS due, COUNT(i.id) AS n
    FROM customers c LEFT JOIN invoices i ON i.customer_id = c.id AND COALESCE(i.is_returned,0) = 0
   GROUP BY c.id ORDER BY due DESC LIMIT ?`, [ctx.limit]);
    return pack({
      kind: 'name',
      understood: 'كشف حساب العملاء',
      title: 'كشف حساب العملاء',
      value: String(rows.length), unit: 'عميل',
      caption: 'أكتر العملاء اللي عليهم فلوس',
      rows: rows.map(r => [r.name, money(r.due) + ' ج', (r.phone || '') + ' — ' + r.n + ' فاتورة']),
      sql: showSql(`SELECT c.name, COALESCE(SUM(i.remaining),0) AS due FROM customers c
  LEFT JOIN invoices i ON i.customer_id = c.id GROUP BY c.id ORDER BY due DESC LIMIT ?`, [ctx.limit]),
      followups: ['مين عنده فلوس عندنا؟', 'أحسن عميل الشهر ده']
    });
  }
  const sql = `SELECT c.name AS name, c.phone AS phone,
  (SELECT COUNT(*) FROM invoices i WHERE i.customer_id = c.id AND COALESCE(i.is_returned,0) = 0) AS orders,
  (SELECT COALESCE(SUM(i.remaining),0) FROM invoices i WHERE i.customer_id = c.id
     AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0) AS due,
  (SELECT COALESCE(SUM(i.net_total),0) FROM invoices i WHERE i.customer_id = c.id
     AND COALESCE(i.is_returned,0) = 0) AS spent,
  (SELECT MAX(i.invoice_date) FROM invoices i WHERE i.customer_id = c.id) AS last_order,
  COALESCE(c.points_balance,0) AS points
  FROM customers c WHERE c.id = ?`;
  const params = [c.id];
  const r = q1(db, sql, params) || {};
  return pack({
    kind: 'name',
    understood: 'كشف حساب ' + r.name,
    title: 'كشف حساب ' + r.name,
    value: money(r.due), unit: 'ج',
    caption: (r.phone || 'من غير رقم') + ' — عليه ' + money(r.due) + ' ج',
    rows: [
      ['إجمالي اللي دفع', money(r.spent) + ' ج'],
      ['عدد الأوردرات', (r.orders || 0) + ' أوردر'],
      ['آخر أوردر', r.last_order ? arDate(r.last_order) : 'مفيش'],
      ['نقاطه', money(r.points) + ' نقطة']
    ],
    sql: showSql(sql, params),
    followups: ['مين عنده فلوس عندنا؟', 'أحسن عميل الشهر ده']
  });
}

function hPayables(db, ctx) {
  const sql = `SELECT COALESCE(s.name,'مورد') AS name, COALESCE(SUM(p.remaining),0) AS due, COUNT(*) AS n
  FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
 WHERE p.remaining > 0 GROUP BY p.supplier_id ORDER BY due DESC`;
  const rows = q(db, sql, []);
  const total = rows.reduce((a, r) => a + Number(r.due || 0), 0);
  return pack({
    understood: 'فلوس الموردين',
    title: 'فلوس عند الموردين',
    value: money(total), unit: 'ج',
    caption: rows.length ? 'على ' + rows.length + ' مورد' : 'مفيش فلوس مستحقة للموردين',
    rows: rows.slice(0, ctx.limit).map(r => [r.name, money(r.due) + ' ج', r.n + ' فاتورة شراء']),
    sql: showSql(sql, []),
    followups: ['المشتريات الشهر ده', 'عدد الموردين']
  });
}

function hPurchases(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total,
       COALESCE(SUM(amount_paid),0) AS paid, COALESCE(SUM(remaining),0) AS rem
  FROM purchases WHERE purchase_date BETWEEN ? AND ?`;
  const params = [lo, hi];
  const r = q1(db, sql, params) || { n: 0, total: 0, paid: 0, rem: 0 };
  return pack({
    understood: 'مشتريات ' + PERIOD_LABEL[ctx.period],
    title: 'المشتريات ' + PERIOD_LABEL[ctx.period],
    value: money(r.total), unit: 'ج',
    caption: r.n ? r.n + ' فاتورة شراء — ' + rangeLabel(lo, hi) : 'مفيش مشتريات في الفترة دي',
    rows: [
      ['المدفوع', money(r.paid) + ' ج'],
      ['المتبقي للموردين', money(r.rem) + ' ج']
    ],
    sql: showSql(sql, params),
    followups: ['فلوس الموردين', 'كام مصاريف النهاردة؟']
  });
}

function hSuppliers(db, ctx) {
  const sql = `SELECT COUNT(*) AS n,
  (SELECT COALESCE(SUM(remaining),0) FROM purchases WHERE remaining > 0) AS due
  FROM suppliers`;
  const r = q1(db, sql, []) || { n: 0, due: 0 };
  const list = q(db, `SELECT name, COALESCE(current_balance,0) AS bal FROM suppliers ORDER BY name LIMIT ?`, [ctx.limit]);
  return pack({
    understood: 'عدد الموردين',
    title: 'الموردين',
    value: String(r.n), unit: 'مورد',
    caption: 'إجمالي المستحق لهم ' + money(r.due) + ' ج',
    rows: list.map(s => [s.name, money(s.bal) + ' ج']),
    sql: showSql(sql, []),
    followups: ['المشتريات الشهر ده', 'فلوس الموردين']
  });
}

function hLoyalty(db, ctx) {
  const sql = `SELECT COUNT(*) AS n, COALESCE(SUM(points_balance),0) AS pts
  FROM customers WHERE COALESCE(points_balance,0) > 0`;
  const r = q1(db, sql, []) || { n: 0, pts: 0 };
  const top = q(db, `SELECT name, COALESCE(points_balance,0) AS p FROM customers
  WHERE COALESCE(points_balance,0) > 0 ORDER BY p DESC LIMIT ?`, [ctx.limit]);
  return pack({
    understood: 'نقاط العملاء',
    title: 'نقاط الولاء',
    value: money(r.pts), unit: 'نقطة',
    caption: 'عند ' + custWord(r.n) + ' — كل 1000 ج بتعمل خصم 10%',
    rows: top.map(t => [t.name, money(t.p) + ' نقطة']),
    sql: showSql(sql, []),
    followups: ['أحسن عميل الشهر ده', 'كام عميل عندنا؟']
  });
}

// ─── إجابات الأوردرات والفواتير ──────────────────────────────────────────────

function hReady(db, ctx) {
  const byTailor = ctx.entity && ctx.entity.type === 'employee';
  const marks = READY_STATUSES.map(() => '?').join(',');
  const sql = `SELECT c.name AS name, i.net_total AS total, i.ready_at AS ready_at,
       i.invoice_number AS num, i.status AS status
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.status IN (${marks}) AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0${byTailor ? ' AND i.tailor_id = ?' : ''}
 ORDER BY COALESCE(i.ready_at, i.invoice_date) ASC`;
  const params = READY_STATUSES.concat(byTailor ? [ctx.entity.row.id] : []);
  const rows = q(db, sql, params);
  const out = rows.slice(0, ctx.limit).map(r => [
    r.name || 'عميل نقدي', money(r.total) + ' ج',
    'فاتورة ' + (r.num || '') + (r.ready_at ? ' — جاهز من ' + arDate(r.ready_at) : '')
  ]);
  if (rows.length > ctx.limit) out.push(['و' + (rows.length - ctx.limit) + ' أوردر غيرهم', '', '']);
  return pack({
    understood: 'الأوردرات الجاهزة للاستلام',
    title: 'جاهز للاستلام',
    value: String(rows.length), unit: 'أوردر',
    caption: 'مستنية العميل ييجي يستلم',
    rows: out, sql: showSql(sql, params),
    followups: ['مين هيستلم النهاردة؟', 'فيه أوردرات متأخرة؟']
  });
}

function hLate(db, ctx) {
  const today = isoDay(ctx.today);
  // المتأخر هو شغل لسه في الورشة وميعاده عدى. الأوردر اللي خلص ومستني العميل
  // مش متأخر علينا — ده بيتحسب في «جاهز للاستلام».
  const marks = READY_STATUSES.map(() => '?').join(',');
  const byTailor = ctx.entity && ctx.entity.type === 'employee';
  const sql = `SELECT c.name AS name, i.pickup_at AS pickup_at, i.invoice_number AS num
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.pickup_at IS NOT NULL AND TRIM(i.pickup_at) <> ''
   AND date(i.pickup_at) < date(?)
   AND i.status <> ? AND i.status NOT IN (${marks})
   AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0${byTailor ? ' AND i.tailor_id = ?' : ''}
 ORDER BY i.pickup_at ASC`;
  const params = [today, DONE_STATUS].concat(READY_STATUSES, byTailor ? [ctx.entity.row.id] : []);
  const rows = q(db, sql, params);
  const out = [];
  for (const r of rows.slice(0, ctx.limit)) {
    const d = String(r.pickup_at).slice(0, 10);
    const days = Math.max(0, Math.round((new Date(today + 'T00:00:00') - new Date(d + 'T00:00:00')) / 86400000));
    out.push([r.name || 'عميل نقدي', 'متأخر ' + dayWord(days), 'فاتورة ' + (r.num || '') + ' — ميعادها ' + arDate(d)]);
  }
  if (rows.length > ctx.limit) out.push(['و' + (rows.length - ctx.limit) + ' أوردر غيرهم', '', 'الأقدم الأول']);
  return pack({
    understood: 'الأوردرات المتأخرة',
    title: 'أوردرات متأخرة',
    value: String(rows.length), unit: 'أوردر',
    caption: 'ميعاد استلامها عدى ولسه ما اتسلمتش',
    rows: out, sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟', 'كام أوردر تحت الشغل؟']
  });
}

function hProgress(db, ctx) {
  const byTailor = ctx.entity && ctx.entity.type === 'employee';
  const marks = WORK_STATUSES.map(() => '?').join(',');
  const sql = `SELECT c.name AS name, i.invoice_date AS d, i.invoice_number AS num, i.tailor_id AS tid
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.status IN (${marks}) AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0${byTailor ? ' AND i.tailor_id = ?' : ''}
 ORDER BY i.invoice_date ASC`;
  const params = WORK_STATUSES.concat(byTailor ? [ctx.entity.row.id] : []);
  const rows = q(db, sql, params);
  const out = [];
  const todayIso = isoDay(ctx.today);
  for (const r of rows.slice(0, ctx.limit)) {
    const d = String(r.d || '').slice(0, 10);
    const days = d ? Math.max(0, Math.round((new Date(todayIso + 'T00:00:00') - new Date(d + 'T00:00:00')) / 86400000)) : 0;
    out.push([r.name || 'عميل نقدي', 'من ' + dayWord(days), 'فاتورة ' + (r.num || '')]);
  }
  if (rows.length > ctx.limit) out.push(['و' + (rows.length - ctx.limit) + ' أوردر غيرهم', '', '']);
  return pack({
    understood: 'أوردرات تحت الشغل',
    title: 'شغالين دلوقتي على',
    value: String(rows.length), unit: 'أوردر',
    caption: 'داخلين الورشة ولسه ما خلصوش',
    rows: out, sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟', 'شغل كل خياط']
  });
}

function hHeld(db, ctx) {
  const sql = `SELECT c.name AS name, i.invoice_number AS num, i.invoice_date AS d,
       (SELECT GROUP_CONCAT(ii.service_name, ' ، ') FROM invoice_items ii
         WHERE ii.invoice_id = i.id) AS items
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE (COALESCE(i.is_held,0) = 1 OR COALESCE(i.needs_pricing,0) = 1)
   AND COALESCE(i.is_returned,0) = 0
 ORDER BY i.invoice_date ASC`;
  const rows = q(db, sql, []);
  const out = rows.slice(0, ctx.limit).map(r => [
    r.name || 'عميل نقدي', 'فاتورة ' + (r.num || ''),
    (r.items || 'من غير سعر') + (r.d ? ' — ' + arDate(r.d) : '')
  ]);
  if (rows.length > ctx.limit) out.push(['و' + (rows.length - ctx.limit) + ' فاتورة غيرهم', '', '']);
  return pack({
    understood: 'الفواتير المعلقة اللي مستنية تسعير',
    title: 'معلقة مستنية تسعير',
    value: String(rows.length), unit: 'فاتورة',
    caption: 'كتبها الصنايعي من الموبايل ومستنية صاحب المحل يحط السعر',
    rows: out, sql: showSql(sql, []),
    followups: ['كام أوردر تحت الشغل؟', 'كام أوردر جاهز للاستلام؟']
  });
}

function hDelivered(db, ctx) {
  const [lo, hi] = ctx.range;
  const byTailor = ctx.entity && ctx.entity.type === 'employee';
  const sql = `SELECT COUNT(*) AS n, COALESCE(SUM(net_total),0) AS v
  FROM invoices
 WHERE status = ? AND date(COALESCE(delivered_at, invoice_date)) BETWEEN ? AND ?
   AND COALESCE(is_returned,0) = 0${byTailor ? ' AND tailor_id = ?' : ''}`;
  const params = byTailor ? [DONE_STATUS, lo, hi, ctx.entity.row.id] : [DONE_STATUS, lo, hi];
  const r = q1(db, sql, params) || { n: 0, v: 0 };
  return pack({
    understood: 'أوردرات اتسلمت ' + PERIOD_LABEL[ctx.period],
    title: 'اتسلم ' + PERIOD_LABEL[ctx.period],
    value: String(r.n), unit: 'أوردر',
    caption: 'بقيمة ' + money(r.v) + ' ج',
    rows: [], sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟', 'مبيعات ' + PERIOD_LABEL[ctx.period]]
  });
}

// مين هيستلم النهاردة: الأوردرات اللي ميعاد استلامها النهاردة ولسه ما اتسلمتش
function hPickupsToday(db, ctx) {
  const today = isoDay(ctx.today);
  const sql = `SELECT c.name AS name, i.pickup_at AS pickup_at, i.invoice_number AS num, i.status AS status
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.pickup_at IS NOT NULL AND date(i.pickup_at) = date(?)
   AND i.status <> ? AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0
 ORDER BY i.pickup_at ASC`;
  const params = [today, DONE_STATUS];
  const rows = q(db, sql, params);
  const out = rows.slice(0, ctx.limit).map(r => {
    const t = String(r.pickup_at).slice(11, 16);
    return [r.name || 'عميل نقدي', (r.status || ''), 'فاتورة ' + (r.num || '') + (t ? ' — الساعة ' + t : '')];
  });
  return pack({
    understood: 'الاستلام النهاردة',
    title: 'هيستلموا النهاردة',
    value: String(rows.length), unit: 'أوردر',
    caption: rows.length ? 'ميعاد استلامهم النهاردة' : 'مفيش مواعيد استلام النهاردة',
    rows: out, sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟', 'فيه أوردرات متأخرة؟']
  });
}

function hExpress(db, ctx) {
  const sql = `SELECT c.name AS name, i.invoice_number AS num, i.express_percent AS pct, i.status AS status
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE COALESCE(i.express_percent,0) > 0 AND i.status <> ? AND COALESCE(i.is_returned,0) = 0
 ORDER BY i.id DESC`;
  const rows = q(db, sql, [DONE_STATUS]);
  const out = rows.slice(0, ctx.limit).map(r => [
    r.name || 'عميل نقدي', '+' + money(r.pct) + '%', 'فاتورة ' + (r.num || '') + ' — ' + (r.status || '')
  ]);
  return pack({
    understood: 'الأوردرات المستعجلة',
    title: 'أوردرات مستعجلة (إكسبرس)',
    value: String(rows.length), unit: 'أوردر',
    caption: 'لسه ما اتسلموش وعليهم زيادة إكسبرس',
    rows: out, sql: showSql(sql, []),
    followups: ['كام أوردر تحت الشغل؟', 'فيه أوردرات متأخرة؟']
  });
}

function hReturns(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COUNT(*) AS n, COALESCE(SUM(total_returned),0) AS v
  FROM returns WHERE return_date BETWEEN ? AND ?`;
  const params = [lo, hi];
  const head = q1(db, sql, params) || { n: 0, v: 0 };
  const rows = q(db, `SELECT r.return_date AS d, r.total_returned AS v, i.invoice_number AS num,
       c.name AS name
  FROM returns r LEFT JOIN invoices i ON i.id = r.original_invoice_id
  LEFT JOIN customers c ON c.id = i.customer_id
 WHERE r.return_date BETWEEN ? AND ? ORDER BY r.return_date DESC LIMIT ?`, [lo, hi, ctx.limit]);
  return pack({
    understood: 'المرتجعات ' + PERIOD_LABEL[ctx.period],
    title: 'مرتجعات ' + PERIOD_LABEL[ctx.period],
    value: money(head.v), unit: 'ج',
    caption: head.n ? invWord(head.n) + ' مرتجعة' : 'مفيش مرتجعات في الفترة دي',
    rows: rows.map(r => [r.name || 'عميل نقدي', money(r.v) + ' ج', 'فاتورة ' + (r.num || '') + ' — ' + arDate(r.d)]),
    sql: showSql(sql, params),
    followups: ['كام مبيعات ' + PERIOD_LABEL[ctx.period] + '؟', 'صافي ' + PERIOD_LABEL[ctx.period] + ' كام؟']
  });
}

// فاتورة واحدة بالرقم: بياناتها وعناصرها
function hInvoiceLookup(db, ctx) {
  const num = ctx.invoiceNumber;
  const sql = `SELECT i.invoice_number AS num, i.invoice_date AS d, i.status AS status,
       i.net_total AS total, i.amount_paid AS paid, i.remaining AS rem, i.payment_method AS pay,
       c.name AS customer, c.phone AS phone, e.name AS tailor, i.pickup_at AS pickup
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
  LEFT JOIN employees e ON e.id = i.tailor_id
 WHERE UPPER(i.invoice_number) = UPPER(?)`;
  const params = [num];
  const inv = q1(db, sql, params);
  if (!inv) {
    return emptyAnswer({
      understood: 'فاتورة رقم ' + num,
      title: 'مفيش فاتورة بالرقم ده',
      caption: 'اتأكد من رقم الفاتورة، أو اسأل عن الفواتير اللي عليها باقي',
      sql: showSql(sql, params),
      followups: ['مين عنده فلوس عندنا؟', 'كام أوردر النهاردة؟']
    });
  }
  const items = q(db, `SELECT service_name, quantity, total FROM invoice_items WHERE invoice_id =
  (SELECT id FROM invoices WHERE UPPER(invoice_number) = UPPER(?))`, [num]);
  return pack({
    kind: 'name',
    understood: 'فاتورة رقم ' + (inv.num || num),
    title: 'فاتورة ' + (inv.num || num) + ' — ' + (inv.customer || 'عميل نقدي'),
    value: money(inv.total), unit: 'ج',
    caption: (inv.status || '') + ' — ' + arDate(inv.d) + (inv.tailor ? ' — الخياط ' + inv.tailor : ''),
    rows: items.map(it => [it.service_name || 'صنف', money(it.total) + ' ج', 'عدد ' + it.quantity])
      .concat([
        ['المدفوع', money(inv.paid) + ' ج'],
        ['الباقي', money(inv.rem) + ' ج'],
        ['طريقة الدفع', inv.pay || ''],
        ['موعد الاستلام', inv.pickup ? arDate(inv.pickup) : 'مش محدد']
      ]),
    sql: showSql(sql, params),
    followups: ['مين عنده فلوس عندنا؟', 'كام أوردر جاهز للاستلام؟']
  });
}

// ─── إجابات الناس والورشة ────────────────────────────────────────────────────

function hTailor(db, ctx) {
  let period = ctx.period;
  if (period === 'today' || period === 'yesterday') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const byTailor = ctx.entity && ctx.entity.type === 'employee';
  const sql = `SELECT e.name AS name, COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS v
  FROM invoices i JOIN employees e ON e.id = i.tailor_id
 WHERE i.status = ? AND date(COALESCE(i.delivered_at, i.invoice_date)) BETWEEN ? AND ?
   AND COALESCE(i.is_returned,0) = 0${byTailor ? ' AND e.id = ?' : ''}
 GROUP BY e.id ORDER BY n DESC, v DESC`;
  const params = byTailor ? [DONE_STATUS, lo, hi, ctx.entity.row.id] : [DONE_STATUS, lo, hi];
  let rows = q(db, sql, params);
  let usedSql = sql, usedParams = params;
  if (!rows.length) {
    usedSql = `SELECT e.name AS name, COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS v
  FROM invoices i JOIN employees e ON e.id = i.tailor_id
 WHERE i.status = ? AND COALESCE(i.is_returned,0) = 0${byTailor ? ' AND e.id = ?' : ''}
 GROUP BY e.id ORDER BY n DESC, v DESC`;
    usedParams = byTailor ? [DONE_STATUS, ctx.entity.row.id] : [DONE_STATUS];
    rows = q(db, usedSql, usedParams);
  }
  if (!rows.length) {
    if (byTailor) {
      const openSql = `SELECT COUNT(*) AS n, COALESCE(SUM(net_total),0) AS v FROM invoices
  WHERE tailor_id = ? AND status <> ? AND COALESCE(is_returned,0) = 0 AND COALESCE(is_held,0) = 0`;
      const open = q1(db, openSql, [ctx.entity.row.id, DONE_STATUS]) || { n: 0, v: 0 };
      return emptyAnswer({
        understood: 'شغل ' + ctx.entity.row.name,
        title: 'شغل ' + ctx.entity.row.name,
        caption: open.n
          ? 'مفيش أوردرات متسلمة في الفترة دي — معاه ' + open.n + ' أوردر شغال بقيمة ' + money(open.v) + ' ج'
          : 'مفيش أوردرات متسلمة ولا شغال لسه',
        sql: showSql(openSql, [ctx.entity.row.id, DONE_STATUS]),
        followups: ['شغل كل خياط', 'كام أوردر تحت الشغل؟']
      });
    }
    return emptyAnswer({
      understood: 'أحسن خياط', title: 'أحسن خياط',
      caption: 'مفيش أوردرات متسلمة لسه',
      sql: showSql(usedSql, usedParams),
      followups: ['شغل كل خياط', 'كام أوردر تحت الشغل؟']
    });
  }
  const best = rows[0];
  const out = [
    ['أوردرات خلصها', best.n + ' أوردر'],
    ['قيمة الشغل', money(best.v) + ' ج'],
    ['متوسط الأوردر', money(Number(best.v) / Number(best.n)) + ' ج']
  ];
  rows.slice(1, ctx.limit).forEach(r => out.push([r.name, r.n + ' أوردر', money(r.v) + ' ج']));
  const caption = (rows.length === 1 && period !== ctx.period)
    ? 'مفيش شغل متسلم في الفترة دي، فالأرقام على كل الشغل المسجل'
    : best.n + ' أوردر متسلم من ' + tailorWord(rows.length);
  return pack({
    kind: 'name',
    understood: 'أحسن خياط في ' + PERIOD_LABEL[period],
    title: 'أحسن خياط ' + PERIOD_LABEL[period],
    value: best.name, unit: '',
    caption, rows: out, sql: showSql(usedSql, usedParams),
    followups: ['شغل كل خياط', 'كام أوردر جاهز للاستلام؟']
  });
}

// شغل كل خياط دلوقتي: اللي في إيده ولسه ما اتسلمش
function hTailorLoad(db, ctx) {
  const sql = `SELECT e.name AS name,
       SUM(CASE WHEN i.status <> ? THEN 1 ELSE 0 END) AS open_n,
       COALESCE(SUM(CASE WHEN i.status <> ? THEN i.net_total ELSE 0 END),0) AS open_v,
       SUM(CASE WHEN i.status = ? THEN 1 ELSE 0 END) AS done_n
  FROM invoices i JOIN employees e ON e.id = i.tailor_id
 WHERE COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0
 GROUP BY e.id ORDER BY open_n DESC`;
  const params = [DONE_STATUS, DONE_STATUS, DONE_STATUS];
  const rows = q(db, sql, params);
  const open = rows.reduce((a, r) => a + Number(r.open_n || 0), 0);
  return pack({
    understood: 'شغل كل خياط',
    title: 'شغل الخياطين دلوقتي',
    value: String(open), unit: 'أوردر مفتوح',
    caption: 'عند ' + tailorWord(rows.length) + ' — اللي في الإيد واللي خلص',
    rows: rows.map(r => [r.name, r.open_n + ' مفتوح', 'خلص ' + r.done_n + ' — بقيمة ' + money(r.open_v) + ' ج']),
    sql: showSql(sql, params),
    followups: ['أحسن خياط الشهر ده', 'كام أوردر تحت الشغل؟']
  });
}

function hEmployees(db, ctx) {
  // عدد الموظفين وأدوارهم من صلاحية شؤون الموظفين، إنما مرتب كل واحد فدي
  // بيانات مرتبات (finance.salaries). فلو اللي بيسأل مش من حقه المرتبات،
  // الاستعلام نفسه ما بيجيبش المرتبات أصلاً.
  const showPay = !!(ctx.can && ctx.can('finance.salaries'));
  const sql = showPay
    ? `SELECT COUNT(*) AS total,
  SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active,
  SUM(CASE WHEN employee_type IN ('ترزي','خياط') OR job_title LIKE '%خياط%' OR job_title LIKE '%ترزي%' OR job_title LIKE '%صنايعي%' THEN 1 ELSE 0 END) AS tailors
  FROM employees`
    : `SELECT COUNT(*) AS total,
  SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active,
  SUM(CASE WHEN employee_type IN ('ترزي','خياط') OR job_title LIKE '%خياط%' OR job_title LIKE '%ترزي%' OR job_title LIKE '%صنايعي%' THEN 1 ELSE 0 END) AS tailors
  FROM employees`;
  const r = q1(db, sql, []) || {};
  const listSql = showPay
    ? `SELECT name, job_title, monthly_salary, is_active FROM employees ORDER BY is_active DESC, name LIMIT ?`
    : `SELECT name, job_title, is_active FROM employees ORDER BY is_active DESC, name LIMIT ?`;
  const list = q(db, listSql, [ctx.limit]);
  return pack({
    understood: 'عدد الموظفين',
    title: 'الموظفين',
    value: String(r.active || 0), unit: 'موظف شغال',
    caption: 'من إجمالي ' + (r.total || 0) + ' — فيهم ' + tailorWord(r.tailors || 0),
    rows: list.map(e => [
      e.name,
      e.job_title || '',
      e.is_active ? (showPay ? money(e.monthly_salary) + ' ج' : 'شغال') : 'موقوف'
    ]),
    sql: showSql(listSql, [ctx.limit]),
    followups: ['الحضور النهاردة', 'شغل كل خياط']
  });
}

function hAttendance(db, ctx) {
  const today = isoDay(ctx.today);
  const sql = `SELECT
  (SELECT COUNT(*) FROM attendance WHERE date = ?) AS present,
  (SELECT COUNT(*) FROM attendance WHERE date = ? AND COALESCE(late_minutes,0) > 0) AS late,
  (SELECT COUNT(*) FROM attendance WHERE date = ? AND check_out IS NOT NULL) AS left_early,
  (SELECT COUNT(*) FROM employees WHERE is_active = 1) AS active`;
  const params = [today, today, today];
  const r = q1(db, sql, params) || {};
  const absent = q(db, `SELECT e.name FROM employees e
 WHERE e.is_active = 1
   AND e.id NOT IN (SELECT employee_id FROM attendance WHERE date = ?)
   AND e.id NOT IN (SELECT employee_id FROM leaves WHERE leave_date = ?)
 ORDER BY e.name LIMIT ?`, [today, today, ctx.limit]);
  return pack({
    understood: 'الحضور النهاردة',
    title: 'الحضور النهاردة',
    value: String(r.present || 0), unit: 'حاضر',
    caption: 'من ' + empWord(r.active || 0) + ' شغالين — منهم ' + (r.late || 0) + ' متأخر',
    rows: absent.map(a => [a.name, 'غايب', 'مفيش تسجيل حضور']),
    sql: showSql(sql, params),
    followups: ['الإجازات الشهر ده', 'حسابات الرواتب الشهر ده']
  });
}

function hLeaves(db, ctx) {
  const [lo, hi] = periodRange(ctx.period === 'today' ? 'month' : ctx.period, ctx.today);
  const sql = `SELECT COUNT(*) AS n FROM leaves WHERE leave_date BETWEEN ? AND ?`;
  const params = [lo, hi];
  const head = q1(db, sql, params) || { n: 0 };
  const rows = q(db, `SELECT e.name, l.leave_date, l.reason FROM leaves l
  LEFT JOIN employees e ON e.id = l.employee_id
 WHERE l.leave_date BETWEEN ? AND ? ORDER BY l.leave_date DESC LIMIT ?`, [lo, hi, ctx.limit]);
  return pack({
    understood: 'الإجازات ' + PERIOD_LABEL[ctx.period],
    title: 'إجازات ' + PERIOD_LABEL[ctx.period],
    value: String(head.n), unit: 'إجازة',
    caption: rangeLabel(lo, hi),
    rows: rows.map(r => [r.name || 'موظف', arDate(r.leave_date), r.reason || '']),
    sql: showSql(sql, params),
    followups: ['الحضور النهاردة', 'عدد الموظفين']
  });
}

function hCustody(db, ctx) {
  const sql = `SELECT e.name AS name, c.item_name AS item, c.quantity AS qty, c.date_given AS d
  FROM custody c LEFT JOIN employees e ON e.id = c.employee_id
 WHERE c.date_returned IS NULL ORDER BY c.date_given ASC`;
  const rows = q(db, sql, []);
  return pack({
    understood: 'العهد اللي في إيد الموظفين',
    title: 'عهد مش مرتجعة',
    value: String(rows.length), unit: 'عهدة',
    caption: 'لسه مع الموظفين وما رجعتش',
    rows: rows.slice(0, ctx.limit).map(r => [r.name || 'موظف', (r.item || '') + ' ×' + r.qty, arDate(r.d)]),
    sql: showSql(sql, []),
    followups: ['عدد الموظفين', 'الحضور النهاردة']
  });
}

function hServices(db, ctx) {
  const sql = `SELECT
  (SELECT COUNT(*) FROM services) AS services,
  (SELECT COUNT(*) FROM service_categories) AS cats,
  (SELECT COALESCE(AVG(sell_price),0) FROM services WHERE sell_price > 0) AS avg_price`;
  const r = q1(db, sql, []) || {};
  const cats = q(db, `SELECT c.name AS cat, COUNT(s.id) AS n, COALESCE(AVG(s.sell_price),0) AS avg
  FROM service_categories c LEFT JOIN services s ON s.category_id = c.id
 GROUP BY c.id ORDER BY n DESC LIMIT ?`, [ctx.limit]);
  return pack({
    understood: 'عدد الخدمات والأصناف',
    title: 'الخدمات والأصناف',
    value: String(r.services || 0), unit: 'صنف',
    caption: 'في ' + (r.cats || 0) + ' قسم — متوسط السعر ' + money(r.avg_price) + ' ج',
    rows: cats.map(c => [c.cat, c.n + ' صنف', 'متوسط ' + money(c.avg) + ' ج']),
    sql: showSql(sql, []),
    followups: ['سعر تعديل بدلة', 'كام مبيعات النهاردة؟']
  });
}

function hServicePrice(db, ctx) {
  const s = ctx.entity && ctx.entity.type === 'service' ? ctx.entity.row : null;
  if (s) {
    const sql = `SELECT s.name AS name, s.sell_price AS sell, s.cost_price AS cost, c.name AS cat
  FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
 WHERE s.id = ?`;
    const params = [s.id];
    const r = q1(db, sql, params) || {};
    return pack({
      kind: 'name',
      understood: 'سعر ' + r.name,
      title: 'سعر ' + r.name,
      value: money(r.sell), unit: 'ج',
      caption: (r.cat || '') + ' — التكلفة ' + money(r.cost) + ' ج',
      rows: [], sql: showSql(sql, params),
      followups: ['عدد الخدمات والأصناف', 'كام مبيعات النهاردة؟']
    });
  }
  const sql = `SELECT s.name AS name, s.sell_price AS sell, c.name AS cat
  FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
 ORDER BY s.sell_price DESC LIMIT ?`;
  const rows = q(db, sql, [ctx.limit]);
  return pack({
    kind: 'name',
    understood: 'أغلى الأصناف',
    title: 'أغلى الأصناف',
    value: rows.length ? money(rows[0].sell) : 'مفيش', unit: rows.length ? 'ج' : '',
    caption: rows.length ? rows[0].name : 'مفيش أصناف مسجلة',
    rows: rows.map(r => [r.name, money(r.sell) + ' ج', r.cat || '']),
    sql: showSql(sql, [ctx.limit]),
    followups: ['عدد الخدمات والأصناف']
  });
}

function hAudit(db, ctx) {
  const today = isoDay(ctx.today);
  const sql = `SELECT COUNT(*) AS n FROM audit_log WHERE date(created_at) = date(?)`;
  const params = [today];
  const head = q1(db, sql, params) || { n: 0 };
  const rows = q(db, `SELECT action, table_name, actor_name, created_at FROM audit_log
  ORDER BY id DESC LIMIT ?`, [ctx.limit]);
  return pack({
    understood: 'سجل العمليات',
    title: 'آخر العمليات',
    value: String(head.n), unit: 'عملية النهاردة',
    caption: 'آخر ' + rows.length + ' حركة في سجل العمليات',
    rows: rows.map(r => [r.action || '', (r.actor_name || '') + (r.table_name ? ' — ' + r.table_name : ''), String(r.created_at || '').slice(0, 16)]),
    sql: showSql(sql, params),
    followups: ['كام أوردر النهاردة؟', 'آخر نسخة احتياطية']
  });
}

function hShifts(db, ctx) {
  const sql = `SELECT id, start_time, end_time, status, opening_cash, expected_cash,
       actual_cash_counted, cash_difference, total_sales, invoice_count
  FROM shifts ORDER BY id DESC LIMIT 1`;
  const s = q1(db, sql, []);
  if (!s) {
    return emptyAnswer({
      understood: 'الشيفت',
      title: 'مفيش شيفتات',
      caption: 'مفيش شيفت مفتوح ولا مقفول لسه',
      sql: showSql(sql, []),
      followups: ['رصيد الخزينة كام؟']
    });
  }
  const open = s.status === 'مفتوح';
  return pack({
    kind: 'name',
    understood: 'آخر شيفت',
    title: open ? 'الشيفت المفتوح' : 'آخر شيفت مقفول',
    value: open ? 'مفتوح' : money(s.cash_difference) + ' ج',
    unit: open ? '' : 'فرق الكاش',
    caption: 'بدأ ' + String(s.start_time || '').slice(0, 16) + (s.end_time ? ' — قفل ' + String(s.end_time).slice(0, 16) : ''),
    rows: [
      ['الكاش الافتتاحي', money(s.opening_cash) + ' ج'],
      ['المفروض في الدرج', money(s.expected_cash) + ' ج'],
      ['اللي اتعد', money(s.actual_cash_counted) + ' ج'],
      ['المبيعات', money(s.total_sales) + ' ج', (s.invoice_count || 0) + ' فاتورة']
    ],
    sql: showSql(sql, []),
    followups: ['رصيد الخزينة كام؟', 'كام مبيعات النهاردة؟']
  });
}

function hBackups(db, ctx) {
  const sql = `SELECT file_name, created_at, file_size_kb, backup_type FROM backups
  ORDER BY id DESC LIMIT 1`;
  const b = q1(db, sql, []);
  if (!b) {
    return emptyAnswer({
      understood: 'آخر نسخة احتياطية',
      title: 'مفيش نسخة احتياطية',
      caption: 'مفيش نسخة متسجلة في البرنامج',
      sql: showSql(sql, []),
      followups: ['سجل العمليات']
    });
  }
  return pack({
    kind: 'name',
    understood: 'آخر نسخة احتياطية',
    title: 'آخر نسخة احتياطية',
    value: arDate(b.created_at),
    unit: '',
    caption: (b.backup_type || '') + ' — ' + money(b.file_size_kb) + ' كيلوبايت',
    rows: [['الملف', b.file_name || '']],
    sql: showSql(sql, []),
    followups: ['سجل العمليات']
  });
}

function hAppChat(db, ctx) {
  // نفس حساب شارة «شات العملاء» على الرئيسية
  const sql = `SELECT COALESCE(SUM(
    (SELECT COUNT(*) FROM app_chat x WHERE x.customer_id = c.id AND x.from_shop = 0
      AND x.id > COALESCE((SELECT MAX(y.id) FROM app_chat y WHERE y.customer_id = c.id
        AND y.from_shop = 1 AND y.body NOT LIKE 'طلبك رقم%'), 0))
  ), 0) AS total
  FROM customers c WHERE EXISTS (SELECT 1 FROM app_chat a WHERE a.customer_id = c.id AND a.from_shop = 0)`;
  const r = q1(db, sql, []) || { total: 0 };
  const last = q(db, `SELECT c.name AS name, a.body AS body, a.created_at AS d
  FROM app_chat a LEFT JOIN customers c ON c.id = a.customer_id
 WHERE a.from_shop = 0 ORDER BY a.id DESC LIMIT ?`, [ctx.limit]);
  return pack({
    understood: 'رسائل العملاء في التطبيق',
    title: 'رسائل العملاء الجديدة',
    value: String(r.total), unit: 'رسالة',
    caption: r.total ? 'مستنية رد من المحل' : 'مفيش رسائل مستنية رد',
    rows: last.map(m => [m.name || 'عميل', String(m.body || '').slice(0, 40), String(m.d || '').slice(0, 16)]),
    sql: showSql(sql, []),
    followups: ['كام عميل عندنا؟', 'كام أوردر جاهز للاستلام؟']
  });
}

// ─── قاموس الأسئلة ───────────────────────────────────────────────────────────
// كل نوع سؤال له كلمات مفتاحية (بالعامية وبالفصحى وبأشهر الأخطاء)، ووزن بيحدد
// مين يكسب لو أكتر من نوع اتطابقوا. الكلمات مكتوبة بعد التطبيع: ة→ه، أ→ا، ى→ي.
//
// المقارنة بتسامح خطأ حرف في الكلمات الطويلة (distance ≤1 من 4 حروف، ≤2 من 7)
// عشان «اوورد» و«اوردر» و«مبعات» و«مبيعات» يوصلوا لنفس الحاجة.

// ─── العملاء: كل الأرقام من الليدجر (نفس دوال الـCRM) ─────────────────────────
// الشات بيقرا بس: مفيش أي INSERT/UPDATE/DELETE هنا. الأرقام جاية من database/crm.js
// اللي بيحسب الرصيد من الحركات (فواتير + مدفوعات + مرتجعات + رصيد افتتاحي).

function crmLib() { return require('./crm'); }

function digitsOf(s) { return String(s || '').replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, ''); }

// العميل المقصود: كود (1001) أو تليفون أو اسم موجود في الداتابيز
function resolveCustomer(db, fq, tokens) {
  const lib = crmLib();
  // كود العميل: رقم من ٤ لـ ٦ أرقام لوحده
  const codeM = fq.match(/(?:^|\s)(\d{4,6})(?:\s|$)/);
  if (codeM) {
    try {
      const row = db.prepare('SELECT id, code, name, phone FROM customers WHERE code = ?').get(codeM[1]);
      if (row) return row;
    } catch (e) {}
  }
  // تليفون: ٩ أرقام أو أكتر
  const d = digitsOf(fq);
  if (d.length >= 9) {
    try {
      const row = db.prepare('SELECT id, code, name, phone FROM customers WHERE phone_norm LIKE ? ORDER BY id LIMIT 1').get('%' + d.slice(-9) + '%');
      if (row) return row;
    } catch (e) {
      try {
        const row = db.prepare("SELECT id, code, name, phone FROM customers WHERE REPLACE(REPLACE(phone,' ',''),'-','') LIKE ? ORDER BY id LIMIT 1").get('%' + d.slice(-9) + '%');
        if (row) return row;
      } catch (e2) {}
    }
  }
  return null;
}

function customerRow(db, id) {
  try { return db.prepare('SELECT id, code, name, phone FROM customers WHERE id = ?').get(id) || null; } catch (e) { return null; }
}

function tierText(db, id) {
  const lib = crmLib();
  try {
    const r = db.prepare(`SELECT
        (SELECT COUNT(*) FROM invoices i WHERE i.customer_id = c.id) AS invoices_count,
        (SELECT COALESCE(SUM(i.net_total),0) FROM invoices i WHERE i.customer_id = c.id) AS spend,
        (SELECT COALESCE(SUM(l.points),0) FROM loyalty_ledger l WHERE l.customer_id = c.id) AS points
      FROM customers c WHERE c.id = ?`).get(id) || {};
    const key = lib.tierOf(r.points, r.invoices_count);
    return { key, label: lib.tierLabel(key), invoices: Number(r.invoices_count) || 0, spend: Number(r.spend) || 0, points: Number(r.points) || 0 };
  } catch (e) { return { key: 'new', label: 'جديد', invoices: 0, spend: 0, points: 0 }; }
}

function hCustomerBalance(db, ctx) {
  const c = ctx.customer || (ctx.entity && ctx.entity.type === 'customer' ? customerRow(db, ctx.entity.row.id) : null);
  if (!c) return hDebtors(db, ctx);
  const lib = crmLib();
  const sum = lib.summary(db, c.id);
  const t = tierText(db, c.id);
  const bal = Number(sum.balance) || 0;
  const rows = [
    ['عدد الفواتير', sum.invoices + ' فاتورة'],
    ['إجمالي الفواتير', money(sum.totalInvoiced) + ' ج'],
    ['باقي على الفواتير', money(sum.openRemaining) + ' ج'],
    ['آخر فاتورة', sum.lastInvoiceDate ? arDate(sum.lastInvoiceDate) : 'مفيش'],
    ['التصنيف', t.label + ' · ' + t.invoices + ' فاتورة · إنفاق ' + money(t.spend) + ' ج']
  ];
  return pack({
    kind: 'num',
    understood: 'رصيد العميل ' + c.name + (c.code ? ' (' + c.code + ')' : ''),
    title: (bal > 0 ? 'عليه ' : bal < 0 ? 'ليه ' : 'حسابه مظبوط ') + money(Math.abs(bal)) + ' ج',
    value: money(Math.abs(bal)), unit: 'ج',
    caption: (c.code ? 'كود ' + c.code + ' · ' : '') + (c.phone || 'من غير رقم') + (bal > 0 ? ' — عليه فلوس' : bal < 0 ? ' — ليه فلوس' : ' — مفيش عليه حاجة'),
    rows,
    sql: showSql('-- من الليدجر: فواتير (مدين) + مدفوعات وتحصيل ومرتجعات (دائن) + رصيد افتتاحي\nSELECT COALESCE(SUM(debit) - SUM(credit), 0) AS balance FROM v_customer_ledger WHERE customer_id = ?', [c.id]),
    followups: ['كشف حساب ' + (c.code || c.name) + ' من أول الشهر', 'مين عليه فلوس؟', 'عملاء بطلوا يجوا']
  });
}

function hCustomerStatement(db, ctx) {
  const c = ctx.customer || (ctx.entity && ctx.entity.type === 'customer' ? customerRow(db, ctx.entity.row.id) : null);
  if (!c) return hDebtors(db, ctx);
  const lib = crmLib();
  const [lo, hi] = ctx.range || [null, null];
  const led = lib.ledger(db, c.id, lo, hi);
  const lines = led.lines.slice(-8).reverse();
  return pack({
    kind: 'num',
    understood: 'كشف حساب ' + c.name + ' من ' + arDate(lo) + ' لـ ' + arDate(hi),
    title: 'كشف حساب ' + c.name,
    value: money(led.balance), unit: 'ج',
    caption: (c.code ? 'كود ' + c.code + ' · ' : '') + lines.length + ' حركة في الفترة · إجمالي مدين ' + money(led.totalDebit) + ' ج · إجمالي دائن ' + money(led.totalCredit) + ' ج',
    rows: lines.map(l => [arDate(l.entry_date), (Number(l.debit) ? 'عليه ' + money(l.debit) : 'دفع ' + money(l.credit)) + ' ج', (l.ref_no || '') + ' — رصيد ' + money(l.balance)]),
    sql: showSql('SELECT kind, entry_date, debit, credit FROM v_customer_ledger WHERE customer_id = ? AND entry_date BETWEEN ? AND ? ORDER BY entry_date', [c.id, lo, hi]),
    followups: ['رصيد ' + (c.code || c.name), 'مين عليه فلوس؟', 'أعمار الديون']
  });
}

function hDebtors(db, ctx) {
  const lib = crmLib();
  const res = lib.searchCustomers(db, { balance: 'debt', limit: Math.max(ctx.limit || 5, 8) });
  const total = res.stats.debts;
  return pack({
    kind: 'num',
    understood: 'مين عليه فلوس',
    title: 'عليهم ' + money(total) + ' ج',
    value: money(total), unit: 'ج',
    caption: res.total + ' عميل عليهم فلوس — دول أول ' + res.rows.length,
    rows: res.rows.map(r => [r.name, money(r.current_balance) + ' ج', (r.code || '') + (r.phone ? ' · ' + r.phone : '')]),
    sql: showSql('SELECT name, current_balance FROM customers WHERE current_balance > 0 ORDER BY current_balance DESC', []),
    followups: ['مين ليه فلوس؟', 'أعمار الديون', 'عملاء بطلوا يجوا']
  });
}

function hCreditors(db, ctx) {
  const lib = crmLib();
  const res = lib.searchCustomers(db, { balance: 'credit', limit: Math.max(ctx.limit || 5, 8) });
  return pack({
    kind: 'num',
    understood: 'مين ليه فلوس',
    title: 'لهم ' + money(res.stats.credits) + ' ج',
    value: money(res.stats.credits), unit: 'ج',
    caption: res.total + ' عميل ليهم فلوس عندنا',
    rows: res.rows.map(r => [r.name, money(Math.abs(r.current_balance)) + ' ج', (r.code || '') + (r.phone ? ' · ' + r.phone : '')]),
    sql: showSql('SELECT name, current_balance FROM customers WHERE current_balance < 0 ORDER BY current_balance ASC', []),
    followups: ['مين عليه فلوس؟', 'أعمار الديون']
  });
}

function hAging(db, ctx) {
  const lib = crmLib();
  const rep = lib.agingReport(db);
  return pack({
    kind: 'num',
    understood: 'أعمار الديون',
    title: 'إجمالي المديونية ' + money(rep.totals.total) + ' ج',
    value: money(rep.totals.total), unit: 'ج',
    caption: rep.customers + ' عميل عليهم فلوس — التوزيع بالأيام',
    rows: [
      ['٠–٣٠ يوم', money(rep.totals.d30) + ' ج'],
      ['٣١–٦٠ يوم', money(rep.totals.d60) + ' ج'],
      ['٦١–٩٠ يوم', money(rep.totals.d90) + ' ج'],
      ['أكتر من ٩٠ يوم', money(rep.totals.d90p) + ' ج'],
      ...rep.rows.slice(0, 5).map(r => [r.name, money(r.total) + ' ج', 'أقدم من ٩٠ يوم: ' + money(r.d90p) + ' ج'])
    ],
    sql: showSql('SELECT c.name, SUM(i.remaining) AS total FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.remaining > 0 GROUP BY c.id ORDER BY total DESC', []),
    followups: ['قائمة التحصيل', 'مين عليه فلوس؟', 'عملاء بطلوا يجوا']
  });
}

function hLapsed(db, ctx) {
  const lib = crmLib();
  let months = 3;
  if (/١٢|12|سنه|سنة/.test(ctx.nq)) months = 12;
  else if (/٦|6|نص سنه|نص سنة/.test(ctx.nq)) months = 6;
  const r = lib.lapsedCustomers(db, { months });
  return pack({
    kind: 'num',
    understood: 'عملاء بطلوا يجوا (' + months + ' شهور)',
    title: r.count + ' عميل بقالهم ' + months + ' شهور مجابوش',
    value: String(r.count), unit: 'عميل',
    caption: r.rows.length ? 'آخر زيارة ليهم وأرقامهم' : 'مفيش عميل بقاله الفترة دي',
    rows: r.rows.slice(0, 8).map(x => [x.name, (x.last_invoice_date ? arDate(x.last_invoice_date) : '') + ' · ' + x.days_since + ' يوم', (x.code || '') + (x.phone ? ' · ' + x.phone : '') + ' · ' + x.invoices_count + ' فاتورة']),
    sql: showSql('SELECT c.name, MAX(i.invoice_date) AS last_visit FROM customers c JOIN invoices i ON i.customer_id = c.id GROUP BY c.id HAVING julianday(\'now\') - julianday(MAX(i.invoice_date)) >= ?', [months * 30]),
    followups: ['مين عليه فلوس؟', 'أعمار الديون']
  });
}

function hCustomerTier(db, ctx) {
  const c = ctx.customer || (ctx.entity && ctx.entity.type === 'customer' ? customerRow(db, ctx.entity.row.id) : null);
  if (!c) {
    const lib = crmLib();
    const res = lib.searchCustomers(db, { tier: 'gold', limit: 8 });
    return pack({
      kind: 'num', understood: 'العملاء الذهبيين', title: res.total + ' عميل ذهبي', value: String(res.total), unit: 'عميل',
      caption: 'اللي إنفاقهم ونقاطهم في أعلى شريحة',
      rows: res.rows.map(r => [r.name, money(r.lifetime_spend) + ' ج', (r.code || '') + ' · ' + r.invoices_count + ' فاتورة']),
      sql: showSql('-- التصنيف من النقاط وعدد الفواتير', []),
      followups: ['مين عليه فلوس؟', 'رصيد ' + (res.rows[0] ? res.rows[0].code : '1001')]
    });
  }
  const t = tierText(db, c.id);
  return pack({
    kind: 'name',
    understood: 'تصنيف ' + c.name,
    title: c.name + ' — ' + t.label,
    value: t.label, unit: '',
    caption: (c.code ? 'كود ' + c.code + ' · ' : '') + t.invoices + ' فاتورة · إنفاق ' + money(t.spend) + ' ج · ' + t.points + ' نقطة',
    rows: [
      ['التصنيف', t.label],
      ['عدد الفواتير', t.invoices + ' فاتورة'],
      ['إجمالي الإنفاق', money(t.spend) + ' ج'],
      ['النقاط', t.points + ' نقطة']
    ],
    sql: showSql('SELECT COUNT(*) AS invoices, COALESCE(SUM(net_total),0) AS spend FROM invoices WHERE customer_id = ?', [c.id]),
    followups: ['رصيد ' + (c.code || c.name), 'كشف حساب ' + (c.code || c.name)]
  });
}

const INTENTS = [
  // ─── العملاء (الليدجر) ────────────────────────────────────────────────────
  {
    id: 'customer_balance', group: 'العملاء والحسابات', weight: 36, cap: 'customers.view', run: hCustomerBalance,
    keys: ['رصيد العميل', 'رصيده', 'عليه كام', 'ليه كام', 'عليه فلوس كام', 'حساب العميل', 'رصيد ١٠٠١'],
    examples: ['رصيد 1001', 'عليه كام أحمد فتحي؟', 'رصيد العميل 1003']
  },
  {
    id: 'customer_statement', group: 'العملاء والحسابات', weight: 38, cap: 'customers.view', run: hCustomerStatement,
    keys: ['كشف حساب', 'كشف حساب العميل', 'حركات العميل'],
    examples: ['كشف حساب 1003 من أول الشهر', 'كشف حساب أحمد فتحي الشهر ده']
  },
  {
    id: 'debtors', group: 'العملاء والحسابات', weight: 34, cap: 'customers.view', run: hDebtors,
    keys: ['مين عليه فلوس', 'عليه فلوس', 'مديونين', 'ديون العملاء', 'مين مديون', 'فلوس عند العملاء'],
    examples: ['مين عليه فلوس؟', 'ديون العملاء كام؟']
  },
  {
    id: 'creditors', group: 'العملاء والحسابات', weight: 34, cap: 'customers.view', run: hCreditors,
    keys: ['مين ليه فلوس', 'ليه فلوس', 'مستحقات للعملاء', 'فلوس للعملاء'],
    examples: ['مين ليه فلوس عندنا؟']
  },
  {
    id: 'aging', group: 'العملاء والحسابات', weight: 36, cap: 'customers.view', run: hAging,
    keys: ['اعمار الديون', 'اعمار الدين', 'قائمة التحصيل', 'تحصيل', 'ديون قديمه', 'مديونيه قديمه'],
    examples: ['أعمار الديون', 'قائمة التحصيل']
  },
  {
    id: 'lapsed', group: 'العملاء والحسابات', weight: 34, cap: 'customers.view', run: hLapsed,
    keys: ['بطلوا يجوا', 'مش بيجوا', 'مارجعوش', 'عملاء قدام', 'عملاء بقالهم'],
    examples: ['عملاء بطلوا يجوا', 'مين بقاله ٦ شهور مجاش؟']
  },
  {
    id: 'customer_tier', group: 'العملاء والحسابات', weight: 30, cap: 'customers.view', run: hCustomerTier,
    keys: ['تصنيف العميل', 'درجة العميل', 'عميل ذهبي', 'عميل مميز', 'التصنيف'],
    examples: ['تصنيف 1001', 'مين العملاء الذهبيين؟']
  },
  // ─── الفلوس والحسابات ─────────────────────────────────────────────────────
  {
    id: 'invoice_lookup', group: 'الأوردرات والفواتير', weight: 40, cap: 'reports.view', run: hInvoiceLookup,
    keys: ['فاتوره رقم', 'فاتوره رقمها', 'invoice'],
    examples: ['فاتورة رقم 1241 فيها ايه؟', 'بيانات فاتورة 1250']
  },
  {
    id: 'customer_lookup', group: 'الناس والخياطين', weight: 30, cap: 'customers.view', run: hCustomerLookup,
    keys: ['كشف حساب', 'حساب العميل', 'بيانات العميل', 'رصيد العميل', 'ملف العميل', 'عميل اسمه'],
    examples: ['كشف حساب أحمد سامي', 'بيانات العميل محمود عبد العال']
  },
  {
    id: 'service_price', group: 'الورشة والإعدادات', weight: 28, cap: 'services.view', run: hServicePrice,
    keys: ['سعر الخدمه', 'سعر الصنف', 'بكام الخدمه', 'بكام الصنف', 'اسعار الخدمات', 'اسعار الاصناف',
      'اغلي الاصناف', 'اغلي الخدمات', 'سعر التعديل', 'سعر البدله'],
    examples: ['سعر تعديل بدلة كام؟', 'أغلى الأصناف عندنا']
  },
  {
    id: 'payables', group: 'الفلوس والحسابات', weight: 24, cap: 'finance.view', run: hPayables,
    keys: ['فلوس الموردين', 'مستحق للموردين', 'حساب الموردين', 'عليا للموردين', 'فلوس للموردين'],
    examples: ['فلوس الموردين كام؟', 'مين الموردين اللي عليهم فلوس؟']
  },
  {
    id: 'treasury', group: 'الفلوس والحسابات', weight: 24, cap: 'finance.view', run: hTreasury,
    keys: ['الخزينه', 'الخزنه', 'الدرج', 'فودافون كاش', 'فودافون', 'انستا باي', 'انستاباي', 'البنك', 'رصيد', 'الكاش اللي'],
    examples: ['رصيد الخزينة كام؟', 'فودافون كاش فيها كام؟', 'الدرج فيه كام دلوقتي؟']
  },
  {
    id: 'salaries', group: 'الناس والخياطين', weight: 22, cap: 'finance.salaries', run: hSalaries,
    keys: ['مرتبات', 'رواتب', 'راتب', 'مرتب', 'حسابات الرواتب', 'المرتب', 'قبضوا', 'قبض'],
    examples: ['حسابات الرواتب الشهر ده', 'المرتبات اتصرفت قد ايه؟']
  },
  {
    id: 'income', group: 'الفلوس والحسابات', weight: 22, cap: 'reports.profit', run: hIncome,
    keys: ['قايمه الدخل', 'الارباح', 'ربح', 'مكسب', 'صافي الربح', 'دخل الشهر'],
    examples: ['قائمة الدخل الشهر ده', 'الأرباح الشهر ده كام؟']
  },
  {
    id: 'attendance', group: 'الناس والخياطين', weight: 20, cap: 'hr.view', run: hAttendance,
    keys: ['حضور', 'انصراف', 'غياب', 'غايب', 'غايبين', 'غاب', 'حضر', 'حاضر', 'حاضرين', 'بصمه'],
    examples: ['مين حاضر النهاردة؟', 'الحضور والانصراف النهاردة']
  },
  {
    id: 'loyalty', group: 'الناس والخياطين', weight: 18, cap: 'customers.view', run: hLoyalty,
    keys: ['نقاط', 'نقط', 'ولاء', 'نقطه'],
    examples: ['نقاط العملاء كام؟', 'مين عنده أكتر نقاط؟']
  },
  {
    id: 'audit', group: 'الورشة والإعدادات', weight: 18, cap: 'audit.view', run: hAudit,
    keys: ['سجل العمليات', 'العمليات', 'مين عدل', 'مين عمل', 'التعديلات', 'سجل التعديل',
      'حركه', 'حركات', 'اخر حركه', 'اخر حركات'],
    examples: ['آخر العمليات في النظام', 'مين عدل النهاردة؟']
  },
  {
    id: 'backups', group: 'الورشة والإعدادات', weight: 18, cap: 'backup.run', run: hBackups,
    keys: ['نسخه احتياطيه', 'نسخ احتياطي', 'الباك اب', 'backup', 'اخر نسخه'],
    examples: ['آخر نسخة احتياطية امتى؟']
  },
  {
    id: 'shifts', group: 'الورشة والإعدادات', weight: 18, cap: 'reports.view', run: hShifts,
    keys: ['شيفت', 'الورديه', 'فتح الدرج', 'قفل الدرج', 'فرق الكاش', 'الشفت'],
    examples: ['آخر شيفت كان فيه فرق كاش؟', 'الشيفت المفتوح من امتى؟']
  },
  {
    id: 'custody', group: 'الناس والخياطين', weight: 18, cap: 'hr.view', run: hCustody,
    keys: ['عهد', 'عهده', 'العهد', 'ماكينه مع'],
    examples: ['العهد اللي في إيد الموظفين', 'فيه عهد مش مرتجعة؟']
  },
  {
    id: 'leaves', group: 'الناس والخياطين', weight: 16, cap: 'hr.view', run: hLeaves,
    keys: ['اجازات', 'اجازه', 'اجازه مرضيه', 'غياب مأذون'],
    examples: ['الإجازات الشهر ده', 'مين خد اجازة؟']
  },
  {
    id: 'deductions', group: 'الناس والخياطين', weight: 16, cap: 'finance.salaries', run: hDeductions,
    keys: ['خصومات', 'خصم', 'اتخصم'],
    examples: ['الخصومات الشهر ده كام؟']
  },
  {
    id: 'incentives', group: 'الناس والخياطين', weight: 16, cap: 'finance.salaries', run: hIncentives,
    keys: ['حوافز', 'حافز', 'مكافأه', 'مكافاه'],
    examples: ['الحوافز الشهر ده كام؟']
  },
  {
    id: 'purchases', group: 'الفلوس والحسابات', weight: 16, cap: 'finance.view', run: hPurchases,
    keys: ['مشتريات', 'مشتري', 'اشتريت', 'اشتري', 'شريات', 'فاتوره شراء', 'فواتير الشراء'],
    examples: ['المشتريات الشهر ده', 'اشتريت بكام الشهر ده؟']
  },
  {
    id: 'revenues', group: 'الفلوس والحسابات', weight: 16, cap: 'finance.view', run: hRevenues,
    keys: ['ايرادات', 'ايراد', 'دخل تاني', 'دخل اخر', 'مصادر دخل'],
    examples: ['الإيرادات الشهر ده', 'كام إيراد دخل النهاردة؟']
  },
  {
    id: 'returns', group: 'الأوردرات والفواتير', weight: 16, cap: 'reports.view', run: hReturns,
    keys: ['مرتجعات', 'مرتجع', 'ارجاع', 'رجعت', 'اترجعت'],
    examples: ['المرتجعات الشهر ده', 'فيه مرتجعات النهاردة؟']
  },
  {
    id: 'express', group: 'الأوردرات والفواتير', weight: 16, cap: 'reports.view', run: hExpress,
    keys: ['مستعجل', 'مستعجله', 'مستعجلين', 'اكسبرس', 'express', 'استعجال', 'عاجل'],
    examples: ['فيه أوردرات مستعجلة؟', 'الأوردرات الإكسبرس']
  },
  {
    id: 'pickups_today', group: 'الأوردرات والفواتير', weight: 16, cap: 'reports.view', run: hPickupsToday,
    keys: ['هيستلم', 'هيستلموا', 'استلام النهارده', 'مواعيد الاستلام', 'ميعاد الاستلام', 'هييجي يستلم'],
    examples: ['مين هيستلم النهاردة؟', 'مواعيد الاستلام النهاردة']
  },
  {
    id: 'app_chat', group: 'الورشة والإعدادات', weight: 16, cap: 'appchat.view', run: hAppChat,
    keys: ['رسايل العملاء', 'رسائل العملاء', 'شات العملاء', 'رسايل جديده', 'رسايل التطبيق'],
    examples: ['فيه رسايل عملاء جديدة؟', 'شات العملاء فيه ايه؟']
  },
  {
    id: 'expenses_top', group: 'الفلوس والحسابات', weight: 16, cap: 'finance.view', run: hExpensesTop,
    keys: ['اعلي انواع المصروفات', 'اعلي انواع المصاريف', 'انواع المصروفات', 'اكتر مصاريف', 'اكبر مصاريف',
      'اكتر حاجه صرفنا', 'فين بتروح الفلوس', 'المصاريف علي ايه'],
    examples: ['أعلى أنواع المصروفات الشهر ده', 'أكتر حاجة صرفنا فيها']
  },
  {
    id: 'employees', group: 'الناس والخياطين', weight: 14, cap: 'hr.view', run: hEmployees,
    keys: ['موظفين', 'الموظفين', 'موظف', 'عمال', 'شغالين عندنا', 'شغال عندنا', 'مين شغال', 'فريق العمل'],
    examples: ['عدد الموظفين كام؟', 'مين شغال عندنا؟']
  },
  {
    id: 'suppliers', group: 'الفلوس والحسابات', weight: 14, cap: 'finance.view', run: hSuppliers,
    keys: ['عدد الموردين', 'الموردين', 'موردين', 'المورد', 'مورد'],
    examples: ['عدد الموردين', 'مين الموردين بتوعنا؟']
  },
  {
    id: 'services_count', group: 'الورشة والإعدادات', weight: 14, cap: 'services.view', run: hServices,
    keys: ['الخدمات', 'الاصناف', 'اقسام الخدمات', 'كام قسم', 'كام صنف', 'كام خدمه', 'الاقسام'],
    examples: ['عدد الخدمات والأصناف', 'كام قسم عندنا؟']
  },
  {
    id: 'tailor_load', group: 'الناس والخياطين', weight: 14, cap: 'reports.view', run: hTailorLoad,
    keys: ['شغل كل خياط', 'شغل الخياطين', 'كل خياط معاه', 'توزيع الشغل', 'مين معاه شغل', 'حمل الشغل'],
    examples: ['شغل كل خياط دلوقتي', 'مين معاه شغل أكتر؟']
  },
  {
    id: 'held', group: 'الأوردرات والفواتير', weight: 14, cap: 'reports.view', run: hHeld,
    keys: ['معلقه', 'معلق', 'مستنيه تسعير', 'مستنيه السعر', 'لسه ما اتسعرتش', 'بدون سعر', 'تحتاج تسعير'],
    examples: ['فيه فواتير معلقة؟', 'كام فاتورة مستنية تسعير؟']
  },
  {
    id: 'late', group: 'الأوردرات والفواتير', weight: 14, cap: 'reports.view', run: hLate,
    keys: ['متاخر', 'متاخره', 'متاخرين', 'اتاخر', 'اتاخرت', 'فات ميعاد', 'عدا ميعاده', 'مواعيدها فاتت', 'متأخر'],
    examples: ['فيه أوردرات متأخرة؟', 'مين اتأخر عليه الشغل؟']
  },
  {
    id: 'ready', group: 'الأوردرات والفواتير', weight: 14, cap: 'reports.view', run: hReady,
    keys: ['جاهز للاستلام', 'جاهزه للاستلام', 'جاهزين للاستلام', 'مستني الاستلام', 'مستنيين الاستلام', 'جاهز', 'جاهزه', 'جاهزين', 'الجاهز'],
    examples: ['كام أوردر جاهز للاستلام؟', 'الجاهز للاستلام كام؟']
  },
  {
    id: 'progress', group: 'الأوردرات والفواتير', weight: 12, cap: 'reports.view', run: hProgress,
    keys: ['تحت الشغل', 'شغالين', 'قيد التنفيذ', 'جوه الورشه', 'في الورشه', 'شغل جاري'],
    examples: ['كام أوردر تحت الشغل؟', 'شغالين على ايه دلوقتي؟']
  },
  {
    id: 'delivered', group: 'الأوردرات والفواتير', weight: 12, cap: 'reports.view', run: hDelivered,
    keys: ['تم التسليم', 'اتسلم', 'اتسلمت', 'سلمنا', 'اتسلموا'],
    examples: ['كام أوردر اتسلم النهاردة؟', 'اتسلم قد ايه الشهر ده؟']
  },
  {
    id: 'advances', group: 'الناس والخياطين', weight: 12, cap: 'hr.view', run: hAdvances,
    keys: ['سلف', 'سلفه', 'عربون', 'مقدم'],
    examples: ['السلف الشهر ده كام؟', 'مين خد سلف؟']
  },
  {
    id: 'tailor', group: 'الناس والخياطين', weight: 12, cap: 'reports.view', run: hTailor,
    keys: ['احسن خياط', 'افضل خياط', 'اكتر خياط', 'خياط شاطر', 'شغل الخياط', 'خياط',
      'صنايعي', 'صنايعيه', 'اشطر خياط', 'اشطر صنايعي', 'احسن صنايعي'],
    examples: ['مين أحسن خياط الشهر ده؟', 'شغل الخياطين الشهر ده']
  },
  {
    id: 'top_customer', group: 'الناس والخياطين', weight: 12, cap: 'reports.view', run: hTopCustomer,
    keys: ['احسن عميل', 'افضل عميل', 'اكتر عميل', 'اكبر عميل', 'اعلي عميل'],
    examples: ['مين أحسن عميل الشهر ده؟', 'أكبر 5 عملاء']
  },
  {
    id: 'receivables', group: 'الفلوس والحسابات', weight: 12, cap: 'customers.view', run: hReceivables,
    keys: ['فلوس عندنا', 'فلوس علي', 'فلوس على', 'الفلوس اللي عند', 'اكتر فلوس', 'اكبر فلوس', 'اكتر مديونيه',
      'عليهم باقي', 'اللي عليهم باقي', 'فواتير عليها باقي',
      'عليهم فلوس', 'عليه فلوس', 'مديون', 'مديونين',
      'ديون', 'باقي عليه', 'متبقي', 'مستحق', 'مستحقات', 'مش دفع', 'مادفع', 'حسابهم', 'الباقي عند'],
    examples: ['مين عنده فلوس عندنا؟', 'كام فلوس على العملاء؟']
  },
  {
    id: 'customers', group: 'الناس والخياطين', weight: 10, cap: 'customers.view', run: hCustomers,
    keys: ['عدد العملاء', 'كام عميل', 'عملاء جدد', 'عميل جديد', 'العملاء'],
    examples: ['كام عميل عندنا؟', 'عملاء جداد الشهر ده']
  },
  {
    id: 'net', group: 'الفلوس والحسابات', weight: 10, cap: 'reports.view', run: hNet,
    keys: ['صافي', 'كسبنا', 'ربحنا', 'طلعنا كام', 'فاضلنا'],
    examples: ['صافي النهاردة كام؟', 'كسبنا كام النهاردة؟']
  },
  {
    id: 'expenses', group: 'الفلوس والحسابات', weight: 10, cap: 'finance.view', run: hExpenses,
    keys: ['مصاريف', 'مصروف', 'صرفت', 'صرفنا', 'التكاليف'],
    examples: ['كام مصاريف النهاردة؟', 'المصاريف الشهر ده']
  },
  {
    id: 'orders', group: 'الأوردرات والفواتير', weight: 10, cap: 'reports.view', run: hOrders,
    keys: ['اوردر', 'اوردرات', 'طلبات', 'طلب', 'عدد الاوردرات'],
    examples: ['كام أوردر النهاردة؟', 'أوردرات الشهر ده']
  },
  {
    id: 'sales', group: 'الفلوس والحسابات', weight: 10, cap: 'reports.view', run: hSales,
    keys: ['مبيعات', 'بعنا', 'بعتنا', 'البيع', 'ايراد المبيعات', 'فاتور', 'عملنا كام', 'عمل كام', 'دخل'],
    examples: ['كام مبيعات النهاردة؟', 'مبيعات الشهر ده']
  }
];

// ─── المطابقة ────────────────────────────────────────────────────────────────

const STOP = new Set(('كام مين فيه فيها في من على عن ايه هو هي احسبلي قولي عايز اعرف النظام المحل ' +
  'عندنا بتاع بتاعت حاليا دلواتي النهارده النهاردة امبارح الشهر الاسبوع السنه الشهراللي فات ' +
  'اللي ده دي كده ازاي ايه؟ كله كل لي مع ولا او ثم ان انا انت').split(' ').filter(Boolean));

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const t = prev; prev = cur; cur = t;
  }
  return prev[n];
}

// «الخياطين» و«خياطين» و«بالخياط» و«بكام» كلهم نفس الكلمة: بنشيل «ال» وبعدها
// حرف جر واحد (ب/ل/ك/ف/و) لو الكلمة لسه فيها 3 حروف على الأقل.
function strip(t) {
  let x = String(t).replace(/^(وال|بال|كال|فال|لل|ال)/, '');
  if (x.length >= 4 && /^[بلطفو]/.test(x)) x = x.slice(1);
  return x;
}

function tokEq(a, b, loose) {
  if (a === b) return true;
  const A = strip(fold(a)), B = strip(fold(b));
  if (A === B) return true;
  if (!loose) return false;            // المطابقة العادية: الكلمة زي ما هي
  const maxLen = Math.max(A.length, B.length);
  if (Math.abs(A.length - B.length) > 2) return false;
  const d = lev(A, B);
  if (maxLen >= 8) return d <= 2;
  if (maxLen >= 5) return d <= 1;
  return false;
}

// كلمة مفتاحية من كلمة أو أكتر، بترجع عدد المرات اللي اتلقت فيها
function keyHits(tokens, kw, loose) {
  const kwTokens = kw.split(' ').filter(Boolean);
  if (!kwTokens.length) return 0;
  let hits = 0;
  for (let i = 0; i + kwTokens.length <= tokens.length; i++) {
    let ok = true;
    for (let j = 0; j < kwTokens.length; j++) {
      if (!tokEq(tokens[i + j], kwTokens[j], loose)) { ok = false; break; }
    }
    if (ok) hits++;
  }
  return hits;
}

function scoreIntent(intent, tokens, loose) {
  let score = 0, matched = 0;
  for (const kw of intent.keys) {
    const h = keyHits(tokens, kw, loose);
    if (h > 0) {
      matched += h;
      score += kw.indexOf(' ') >= 0 ? 2 : 1;
    }
  }
  if (!matched) return 0;
  return intent.weight + score * 2;
}

// دورين: الأول بالكلمة زي ما هي، ولو مفيش ولا نوع اتطابق ندور بالتقريب
// (خطأ حرف واحد). كده الخطأ المطبعي مش بيغلب كلمة صحيحة موجودة في السؤال.
function pickIntent(tokens, allowInvoiceLookup, can) {
  const list = INTENTS.filter(it => (allowInvoiceLookup || it.id !== 'invoice_lookup') && (!can || can(it.cap)));
  for (const loose of [false, true]) {
    let best = null, bestScore = 0;
    for (const it of list) {
      const sc = scoreIntent(it, tokens, loose);
      if (sc > bestScore) { best = it; bestScore = sc; }
    }
    if (best) return best;
  }
  return null;
}

// ─── مفيش طريق مسدود: أقرب 3 أسئلة + القايمة كلها ────────────────────────────
function nearest(tokens, limit, can) {
  const words = tokens.filter(t => t.length >= 3 && !STOP.has(t));
  const scored = [];
  for (const it of INTENTS) {
    if (can && !can(it.cap)) continue;
    const bank = new Set();
    it.examples.forEach(ex => norm(ex).split(' ').forEach(t => { if (t && !STOP.has(t)) bank.add(t); }));
    it.keys.forEach(k => k.split(' ').forEach(t => { if (t) bank.add(t); }));
    let hit = 0;
    for (const w of words) {
      for (const b of bank) { if (tokEq(w, b)) { hit += 1; break; } }
    }
    if (hit > 0) scored.push({ it, hit });
  }
  scored.sort((a, b) => b.hit - a.hit);
  const out = [];
  for (const s of scored) {
    if (out.length >= limit) break;
    const q = s.it.examples[0];
    if (out.indexOf(q) < 0) out.push(q);
  }
  // لو لسه مش كاملين، نكمّل من الأسئلة المقترحة عشان مفيش طريق مسدود
  for (const q of allowedSuggestions(can)) {
    if (out.length >= limit) break;
    if (out.indexOf(q) < 0) out.push(q);
  }
  return out;
}

function catalog(can) {
  const groups = [];
  for (const it of INTENTS) {
    if (can && !can(it.cap)) continue;
    let g = groups.find(x => x.name === it.group);
    if (!g) { g = { name: it.group, questions: [] }; groups.push(g); }
    it.examples.forEach(q => { if (g.questions.indexOf(q) < 0) g.questions.push(q); });
  }
  return groups;
}

// الأسئلة المقترحة نفسها بتتفلتر بنفس الصلاحية، عشان مفيش سؤال معروض ومرفوض
function allowedSuggestions(can) {
  if (!can) return SUGGEST.slice();
  return SUGGEST.filter(q => {
    const it = pickIntent(fold(norm(q)).split(' '), false, () => true);
    return it ? can(it.cap) : false;
  });
}

const SUGGEST = [
  'كام مبيعات النهاردة؟',
  'مين عنده فلوس عندنا؟',
  'فيه أوردرات متأخرة؟',
  'مين أحسن خياط الشهر ده؟',
  'كام مصاريف النهاردة؟',
  'كام أوردر جاهز للاستلام؟'
];


// سؤال عن عميل محدد (كود/تليفون/اسم): بيتوجّه لليدجر قبل أي نوع تاني
function routeCustomer(db, ctx, fq, can) {
  if (!ctx.customer) return null;
  if (!can('customers.view')) return hDenied({ id: 'customer_balance', cap: 'customers.view' }, fq, can);
  const tag = (ans, id) => { if (ans && !ans.intent) ans.intent = id; return ans; };
  if (/كشف|حركات|سجل/.test(fq)) return tag(hCustomerStatement(db, ctx), 'customer_statement');
  if (/تصنيف|درجه|درجة/.test(fq)) return tag(hCustomerTier(db, ctx), 'customer_tier');
  if (/رصيد|عليه|ليه|حساب|فاتور|عميل|بقاله/.test(fq)) return tag(hCustomerBalance(db, ctx), 'customer_balance');
  return null;
}

// ─── المدخل ──────────────────────────────────────────────────────────────────

function hHelp(nq, db, today, can) {
  let sugg = [];
  try { sugg = nearest(nq ? nq.split(' ') : [], 3, can); } catch (e) { sugg = []; }
  if (!sugg.length) sugg = allowedSuggestions(can).slice(0, 3);
  return {
    kind: 'help',
    understood: 'مش واضح',
    title: 'مش فاهم السؤال ده',
    value: '',
    unit: '',
    caption: 'اسألني عن أي حاجة في المحل بالمصري — المبيعات، المصاريف، العملاء، الخياطين، الأوردرات، الخزينة، الموظفين. يمكن تقصد واحدة من دول:',
    rows: [],
    sql: '',
    followups: sugg,
    catalog: catalog()
  };
}

// الأسئلة اللي مش عن بيانات: «رأيك في الشغل»، «أعمل إيه عشان أزوّد المبيعات».
// دي محتاجة موديل لغوي (إنترنت واشتراك)، فالبرنامج بيقول الحقيقة بدل ما يخترع
// رأي، وبيقدّم أقرب أسئلة بيانات ممكن تفيد.
const ADVICE = /رايك|رأيك|نصيحه|نصيحة|تنصح|اعمل ايه|اعمل إيه|اعملها ازاي|ازود|ازوّد|ازاي ازيد|شايف الشغل|ايه رايك|اقترح|اقتراح|تنصحني/;

function hAdvice(nq, can) {
  let sugg = [];
  try { sugg = nearest(nq.split(' '), 3, can); } catch (e) {}
  if (!sugg.length) sugg = allowedSuggestions(can).slice(0, 3);
  return {
    kind: 'help',
    understood: 'سؤال رأي',
    title: 'ده سؤال رأي مش رقم',
    value: '', unit: '',
    caption: 'أنا بقرا أرقام من داتابيز المحل بس — مفيش عندي رأي ولا نصايح. إنما أقدر أوريك الأرقام اللي بتساعدك تقرر:',
    rows: [], sql: '',
    followups: sugg,
    catalog: catalog(can)
  };
}

// سؤال عن بيانات مش من صلاحية اللي بيسأل: بنقولها صريحة، وبنقدّم اللي يقدر يسأله
function hDenied(intent, nq, can) {
  let sugg = [];
  try { sugg = nearest(nq ? nq.split(' ') : [], 3, can); } catch (e) { sugg = []; }
  if (!sugg.length) sugg = allowedSuggestions(can).slice(0, 3);
  return {
    intent: intent.id,
    kind: 'denied',
    understood: 'مش مسموح',
    title: 'مش مسموح لك بالسؤال ده',
    value: '', unit: '',
    caption: 'السؤال ده عن بيانات مش من ضمن صلاحيتك في المحل. اللي تقدر تسأل عنه:',
    rows: [], sql: '',
    followups: sugg,
    catalog: catalog(can)
  };
}

function ask(db, question, opts) {
  const today = (opts && opts.today) ? new Date(opts.today) : new Date();
  // الصلاحية جاية من العملية الرئيسية (roles.capsFor)، ومفيش صلاحية معناها مفيش إجابة
  const can = (opts && typeof opts.can === 'function') ? opts.can : function () { return false; };
  const nq = norm(question);
  if (!nq) return hHelp('', db, today, can);
  const fq = fold(nq);
  const tokens = fq.split(' ').filter(Boolean);

  let period = 'today';
  for (const [name, pats] of PERIODS) {
    if (pats.some(p => p.test(nq))) { period = name; break; }
  }

  const ctx = {
    db, period, today, nq: fq, tokens, can,
    range: periodRange(period, today),
    limit: readLimit(fq),
    entity: null,
    invoiceNumber: null
  };

  // عميل محدد بالكود أو التليفون؟ (1001 / 01000000001)
  try { ctx.customer = resolveCustomer(db, fq, tokens); } catch (e) { ctx.customer = null; }
  if (ctx.customer) {
    const direct = routeCustomer(db, ctx, fq, can);
    if (direct) return direct;
  }

  // ─── 1) المطابقة من غير داتابيز، والصلاحية قبل أي استعلام ────────────────
  // نوع السؤال بيتعرف من الكلمات بس. لو اللي بيسأل مش من حقه النوع ده، بنقفل
  // هنا ومفيش أي SELECT بيتبني أصلاً.
  const preIntent = pickIntent(tokens, /فاتوره|invoice/.test(fq) && /(?:فاتوره|invoice|رقم)\s*#?\s*([a-z]{0,4}-?\d{1,10})/i.test(fq), null);
  if (preIntent && !can(preIntent.cap)) return hDenied(preIntent, fq, can);

  // رقم فاتورة في السؤال
  const invM = fq.match(/(?:فاتوره|invoice|رقم)\s*#?\s*([a-z]{0,4}-?\d{1,10})/i);
  if (invM && /فاتوره|invoice/.test(fq)) ctx.invoiceNumber = invM[1];

  const tagged = (ans, id) => { if (ans && !ans.intent) ans.intent = id; return ans; };
  const deny = (id) => {
    const it = INTENTS.find(x => x.id === id) || { id: id, cap: '' };
    return hDenied(it, fq, can);
  };

  // ─── 2) الاسم اللي في السؤال بيحدد نوع الإجابة ───────────────────────────
  try {
    ctx.entity = findEntity(db, tokens);
  } catch (e) { ctx.entity = null; }

  if (ctx.entity && ctx.entity.type === 'customer') {
    try { ctx.customer = customerRow(db, ctx.entity.row.id); } catch (e) {}
    const viaName = routeCustomer(db, ctx, fq, can);
    if (viaName) return viaName;
  }

  if (ctx.entity) {
    if (ctx.entity.type === 'service' && /سعر|بكام|تمن/.test(fq)) {
      return can('services.view') ? tagged(hServicePrice(db, ctx), 'service_price') : deny('service_price');
    }
    if (ctx.entity.type === 'customer' && /كشف|حساب|بيانات|رصيد|ملف/.test(fq)) {
      return can('customers.view') ? tagged(hCustomerLookup(db, ctx), 'customer_lookup') : deny('customer_lookup');
    }
    if (ctx.entity.type === 'employee' && /شغل|اوردر|فاتور|خلص|سلم|عمل/.test(fq)) {
      return can('reports.view') ? tagged(hTailor(db, ctx), 'tailor') : deny('tailor');
    }
  }

  if (ctx.invoiceNumber) {
    return can('reports.view') ? tagged(hInvoiceLookup(db, ctx), 'invoice_lookup') : deny('invoice_lookup');
  }

  if (ADVICE.test(fq)) return tagged(hAdvice(fq, can), 'advice');

  // ─── 3) النوع اللي اتطابق، وبعدها التنفيذ ────────────────────────────────
  const intent = pickIntent(tokens, !!ctx.invoiceNumber, can);
  if (!intent) return hHelp(fq, db, today, can);
  try {
    const out = intent.run(db, ctx);
    if (out && !out.intent) out.intent = intent.id;
    return out;
  } catch (err) {
    return {
      kind: 'error',
      understood: 'حصلت مشكلة وأنا بجيب الرقم',
      title: 'مش قادر أجيب الرقم ده',
      value: '', unit: '',
      caption: String(err && err.message ? err.message : err),
      rows: [], sql: '',
      followups: allowedSuggestions(can).slice(0, 3),
      catalog: catalog(can)
    };
  }
}

function suggest(db, can) {
  let shop = '';
  try {
    const r = db.prepare('SELECT company_name FROM company_settings WHERE id = 1').get();
    shop = (r && r.company_name) || '';
  } catch (e) { shop = ''; }
  return {
    questions: allowedSuggestions(can),
    shop,
    today: arDate(isoDay(new Date())),
    catalog: catalog(can)
  };
}

module.exports = { ask, suggest, norm, fold, periodRange, catalog, SUGGEST, INTENTS, READY_STATUSES };
