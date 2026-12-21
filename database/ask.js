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

function num(n) { return money(n); }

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
  s = s.replace(/[أإآ]/g, 'ا');
  s = s.replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  s = s.replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));  // أرقام عربية
  s = s.replace(/[؟?!.,،;:"']/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

const PERIODS = [
  ['lastmonth', [/الشهر اللي فات/, /الشهر الماضي/, /شهر اللي فات/]],
  ['yesterday', [/امبارح/, /\bامس\b/, /البارح/, /امس/]],
  ['week', [/الاسبوع/, /اخر 7/, /اخر سبع/, /7 ايام/, /اخر اسبوع/]],
  ['month', [/الشهر/, /شهر/]],
  ['today', [/النهارده/, /النهاردة/, /\bاليوم\b/, /دلوقتي/, /حالا/]]
];

const PERIOD_LABEL = {
  today: 'النهاردة', yesterday: 'امبارح', week: 'آخر 7 أيام',
  month: 'الشهر ده', lastmonth: 'الشهر اللي فات'
};

const RULES = {
  held: [/معلقه/, /معلق/, /مستنيه تسعير/, /مستنيه السعر/, /لسه ما اتسعرتش/, /بدون سعر/, /تحتاج تسعير/],
  late: [/متاخر/, /اتاخر/, /فات ميعاد/, /عدا ميعاده/, /مواعيدها فاتت/, /اتاخرت/],
  ready: [/جاهز للاستلام/, /جاهزه للاستلام/, /جاهزين للاستلام/, /مستني الاستلام/, /مستنيين الاستلام/, /جاهز/],
  advances: [/سلف/, /سلفه/, /عربون/, /مقدم/],
  tailor: [/خياط/, /خياطين/, /صنايعي/, /صنايعيه/, /ترزي/, /مين شغله/, /الورشه/, /شغل الخياطين/],
  top_customer: [/احسن عميل/, /افضل عميل/, /اكتر عميل/, /اكبر عميل/],
  receivables: [/فلوس عندنا/, /عليهم فلوس/, /عليه فلوس/, /مديون/, /مديونين/, /ديون/,
    /باقي عليه/, /متبقي/, /مستحق/, /مش دفع/, /مادفع/, /حسابهم/, /الباقي/],
  net: [/صافي/, /الدرج/, /كسبنا كام/, /ربحنا كام/],
  expenses: [/مصاريف/, /مصروف/, /صرفت/, /صرفنا/, /التكاليف/],
  customers: [/كام عميل/, /عدد العملاء/, /عملاء جدد/, /عميل جديد/, /العملاء/],
  delivered: [/تم التسليم/, /اتسلم/, /اتسلمت/, /سلمنا/],
  progress: [/تحت الشغل/, /شغالين/, /قيد التنفيذ/, /جوه الورشه/, /في الورشه/],
  sales: [/مبيعات/, /بعنا/, /بعتنا/, /البيع/, /ايراد/, /دخل/, /فاتور/, /كسب/, /عملنا/, /طلعنا/],
  orders: [/كام اوردر/, /عدد الاوردرات/, /اوردرات النهارده/, /كام طلب/, /اوردر/, /طلبات/]
};

// الأخص الأول: «معلقة» قبل «مصاريف»، و«متأخر» قبل «جاهز»…
const CHAIN = ['held', 'late', 'ready', 'advances', 'tailor', 'top_customer',
  'receivables', 'net', 'expenses', 'customers', 'delivered', 'progress', 'sales', 'orders'];

const SUGGEST = [
  'كام مبيعات النهاردة؟',
  'مين عنده فلوس عندنا؟',
  'فيه أوردرات متأخرة؟',
  'مين أحسن خياط الشهر ده؟',
  'كام مصاريف النهاردة؟',
  'كام أوردر جاهز للاستلام؟'
];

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
  if (period === 'month') {
    return [isoDay(new Date(t.getFullYear(), t.getMonth(), 1)), isoDay(t)];
  }
  if (period === 'lastmonth') {
    const lo = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    const hi = new Date(t.getFullYear(), t.getMonth(), 0);
    return [isoDay(lo), isoDay(hi)];
  }
  return [isoDay(t), isoDay(t)];
}

function spanText(lo, hi, count) {
  if (lo === hi) return 'من ' + invWord(count) + ' بتاريخ ' + arDate(lo);
  return 'من ' + invWord(count) + ' من ' + arDate(lo) + ' لـ ' + arDate(hi);
}

// ─── شكل الإجابة ─────────────────────────────────────────────────────────────
function pack(o) {
  return {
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

// ─── الإجابات ────────────────────────────────────────────────────────────────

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

  return pack({
    understood: 'مبيعات ' + PERIOD_LABEL[ctx.period],
    title: 'مبيعات ' + PERIOD_LABEL[ctx.period],
    value: money(head.total), unit: 'ج',
    caption: head.orders ? spanText(lo, hi, head.orders) : 'مفيش فواتير في الفترة دي',
    rows, sql: showSql(sql, params),
    followups: ['مين عنده فلوس عندنا؟', 'كام مصاريف النهاردة؟']
  });
}

function hReceivables(db, ctx) {
  const sql = `SELECT c.name AS name, SUM(i.remaining) AS bal, COUNT(*) AS n
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.remaining > 0 AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0
 GROUP BY c.id ORDER BY bal DESC`;
  const all = q(db, sql, []);
  const total = all.reduce((a, r) => a + Number(r.bal || 0), 0);
  const out = all.slice(0, 5).map(r => [r.name || 'عميل نقدي', money(r.bal) + ' ج', invWord(r.n)]);
  if (all.length > 5) {
    const rest = all.slice(5).reduce((a, r) => a + Number(r.bal || 0), 0);
    out.push(['و' + (all.length - 5) + ' عميل غيرهم', money(rest) + ' ج']);
  }
  return pack({
    understood: 'فلوس العملاء اللي عندنا',
    title: 'فلوس عند العملاء',
    value: money(total), unit: 'ج',
    caption: 'عند ' + custWord(all.length),
    rows: out, sql: showSql(sql, []),
    followups: ['مين أحسن عميل الشهر ده؟', 'فيه أوردرات متأخرة؟']
  });
}

function hLate(db, ctx) {
  const today = isoDay(ctx.today);
  // المتأخر هو شغل لسه في الورشة وميعاده عدى. الأوردر اللي خلص ومستني العميل
  // مش متأخر علينا — ده بيتحسب في «جاهز للاستلام».
  const marks = READY_STATUSES.map(() => '?').join(',');
  const sql = `SELECT c.name AS name, i.pickup_at AS pickup_at, i.invoice_number AS num
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.pickup_at IS NOT NULL AND TRIM(i.pickup_at) <> ''
   AND date(i.pickup_at) < date(?)
   AND i.status <> ? AND i.status NOT IN (${marks})
   AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0
 ORDER BY i.pickup_at ASC`;
  const params = [today, DONE_STATUS].concat(READY_STATUSES);
  const rows = q(db, sql, params);
  const out = [];
  for (const r of rows.slice(0, 5)) {
    const d = String(r.pickup_at).slice(0, 10);
    const days = Math.max(0, Math.round((new Date(today + 'T00:00:00') - new Date(d + 'T00:00:00')) / 86400000));
    out.push([r.name || 'عميل نقدي', 'متأخر ' + dayWord(days), 'فاتورة ' + (r.num || '') + ' — ميعادها ' + arDate(d)]);
  }
  if (rows.length > 5) out.push(['و' + (rows.length - 5) + ' أوردر غيرهم', '', 'الأقدم الأول']);
  return pack({
    understood: 'الأوردرات المتأخرة',
    title: 'أوردرات متأخرة',
    value: String(rows.length), unit: 'أوردر',
    caption: 'ميعاد استلامها عدى ولسه ما اتسلمتش',
    rows: out, sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟', 'كام أوردر تحت الشغل؟']
  });
}

function hReady(db, ctx) {
  const marks = READY_STATUSES.map(() => '?').join(',');
  const sql = `SELECT c.name AS name, i.net_total AS total, i.ready_at AS ready_at,
       i.invoice_number AS num, i.status AS status
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.status IN (${marks}) AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0
 ORDER BY COALESCE(i.ready_at, i.invoice_date) ASC`;
  const params = READY_STATUSES.slice();
  const rows = q(db, sql, params);
  const out = rows.slice(0, 5).map(r => [
    r.name || 'عميل نقدي', money(r.total) + ' ج',
    'فاتورة ' + (r.num || '') + (r.ready_at ? ' — جاهز من ' + arDate(r.ready_at) : '')
  ]);
  if (rows.length > 5) out.push(['و' + (rows.length - 5) + ' أوردر غيرهم', '', '']);
  return pack({
    understood: 'الأوردرات الجاهزة للاستلام',
    title: 'جاهز للاستلام',
    value: String(rows.length), unit: 'أوردر',
    caption: 'مستنية العميل ييجي يستلم',
    rows: out, sql: showSql(sql, params),
    followups: ['فيه أوردرات متأخرة؟', 'كام مبيعات النهاردة؟']
  });
}

function hTailor(db, ctx) {
  let period = ctx.period;
  if (period !== 'month' && period !== 'week' && period !== 'lastmonth') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const sql = `SELECT e.name AS name, COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS v
  FROM invoices i JOIN employees e ON e.id = i.tailor_id
 WHERE i.status = ? AND date(COALESCE(i.delivered_at, i.invoice_date)) BETWEEN ? AND ?
   AND COALESCE(i.is_returned,0) = 0
 GROUP BY e.id ORDER BY n DESC, v DESC`;
  const params = [DONE_STATUS, lo, hi];
  let rows = q(db, sql, params);
  let usedSql = sql, usedParams = params;
  if (!rows.length) {
    usedSql = `SELECT e.name AS name, COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS v
  FROM invoices i JOIN employees e ON e.id = i.tailor_id
 WHERE i.status = ? AND COALESCE(i.is_returned,0) = 0
 GROUP BY e.id ORDER BY n DESC, v DESC`;
    usedParams = [DONE_STATUS];
    rows = q(db, usedSql, usedParams);
  }
  if (!rows.length) {
    return pack({
      understood: 'أحسن خياط', title: 'أحسن خياط',
      value: 'مفيش', unit: '', caption: 'مفيش أوردرات متسلمة لسه',
      rows: [], sql: showSql(usedSql, usedParams),
      followups: ['كام أوردر تحت الشغل؟', 'كام أوردر جاهز للاستلام؟']
    });
  }
  const best = rows[0];
  const out = [
    ['أوردرات خلصها', best.n + ' أوردر'],
    ['قيمة الشغل', money(best.v) + ' ج'],
    ['متوسط الأوردر', money(Number(best.v) / Number(best.n)) + ' ج']
  ];
  if (rows.length > 1) out.push(['بعده', rows[1].name + ' — ' + rows[1].n + ' أوردر']);
  const caption = rows.length === 1 && period !== ctx.period
    ? 'مفيش شغل متسلم في الفترة دي، فالأرقام على كل الشغل المسجل'
    : rows[0].n + ' أوردر متسلم من ' + tailorWord(rows.length);
  return pack({
    kind: 'name',
    understood: 'أحسن خياط في ' + PERIOD_LABEL[period],
    title: 'أحسن خياط ' + PERIOD_LABEL[period],
    value: best.name, unit: '',
    caption, rows: out, sql: showSql(usedSql, usedParams),
    followups: ['كام أوردر تحت الشغل؟', 'كام أوردر جاهز للاستلام؟']
  });
}

function hExpenses(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS n
  FROM expenses WHERE date BETWEEN ? AND ?`;
  const params = [lo, hi];
  const head = q1(db, sql, params) || { total: 0, n: 0 };
  const catsSql = `SELECT type_name AS cat, SUM(amount) AS a
  FROM expenses WHERE date BETWEEN ? AND ?
 GROUP BY type_name ORDER BY a DESC`;
  const cats = q(db, catsSql, params);
  const out = cats.slice(0, 4).map(c => [c.cat || 'مصروف', money(c.a) + ' ج']);
  return pack({
    understood: 'مصاريف ' + PERIOD_LABEL[ctx.period],
    title: 'مصاريف ' + PERIOD_LABEL[ctx.period],
    value: money(head.total), unit: 'ج',
    caption: head.n ? head.n + ' حركة مصروف' : 'مفيش مصاريف في الفترة دي',
    rows: out, sql: showSql(sql, params),
    followups: ['صافي النهاردة كام؟', 'كام مبيعات النهاردة؟']
  });
}

// صافي اليوم بنفس حساب تقرير اليوم اللي بيتبعت كل يوم:
// (المدفوع من فواتير اليوم + الإيرادات) − (المصاريف + المرتجعات) − (السلف + المرتبات)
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
  const net = inc - exp - adv;
  const out = [
    ['الدخل (المدفوع + إيرادات)', money(inc) + ' ج'],
    ['المصاريف والمرتجعات', money(exp) + ' ج'],
    ['السلف والمرتبات', money(adv) + ' ج']
  ];
  return pack({
    understood: 'صافي ' + PERIOD_LABEL[ctx.period],
    title: 'صافي ' + PERIOD_LABEL[ctx.period],
    value: money(net), unit: 'ج',
    caption: 'الدخل ناقص المصاريف والسلف — نفس حساب تقرير اليوم',
    rows: out, sql: showSql(sql, params),
    followups: ['كام مصاريف النهاردة؟', 'مين عنده فلوس عندنا؟']
  });
}

function hAdvances(db, ctx) {
  let period = ctx.period;
  if (period !== 'month' && period !== 'week' && period !== 'lastmonth') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const sql = `SELECT e.name AS name, SUM(a.amount) AS v, COUNT(*) AS n
  FROM advances a JOIN employees e ON e.id = a.employee_id
 WHERE a.date BETWEEN ? AND ?
 GROUP BY e.id ORDER BY v DESC`;
  const params = [lo, hi];
  const rows = q(db, sql, params);
  const total = rows.reduce((a, r) => a + Number(r.v || 0), 0);
  const out = rows.map(r => [r.name, money(r.v) + ' ج', advWord(r.n)]);
  return pack({
    understood: 'سلف الموظفين ' + PERIOD_LABEL[period],
    title: 'سلف الموظفين ' + PERIOD_LABEL[period],
    value: money(total), unit: 'ج',
    caption: advWord(rows.reduce((a, r) => a + Number(r.n || 0), 0)) + ' في ' + PERIOD_LABEL[period],
    rows: out, sql: showSql(sql, params),
    followups: ['صافي النهاردة كام؟', 'كام مصاريف النهاردة؟']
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
  const out = [
    ['عملاء جداد الشهر ده', custWord(r.fresh)],
    ['اتعاملوا معانا آخر 30 يوم', custWord(r.busy)]
  ];
  return pack({
    understood: 'عدد العملاء',
    title: 'عملاء المحل',
    value: String(r.total), unit: 'عميل',
    caption: 'في داتابيز المحل (' + arDate(today) + ')',
    rows: out, sql: showSql(sql, params),
    followups: ['مين أحسن عميل الشهر ده؟']
  });
}

function hProgress(db, ctx) {
  const sql = `SELECT c.name AS name, i.invoice_date AS d, i.invoice_number AS num
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE i.status = 'تحت الشغل' AND COALESCE(i.is_returned,0) = 0 AND COALESCE(i.is_held,0) = 0
 ORDER BY i.invoice_date ASC`;
  const rows = q(db, sql, []);
  const out = [];
  for (const r of rows.slice(0, 5)) {
    const d = String(r.d || '').slice(0, 10);
    const days = d ? Math.max(0, Math.round((new Date(isoDay(ctx.today) + 'T00:00:00') - new Date(d + 'T00:00:00')) / 86400000)) : 0;
    out.push([r.name || 'عميل نقدي', 'من ' + dayWord(days), 'فاتورة ' + (r.num || '')]);
  }
  if (rows.length > 5) out.push(['و' + (rows.length - 5) + ' أوردر غيرهم', '', '']);
  return pack({
    understood: 'أوردرات تحت الشغل',
    title: 'شغالين دلوقتي على',
    value: String(rows.length), unit: 'أوردر',
    caption: 'داخلين الورشة ولسه ما خلصوش',
    rows: out, sql: showSql(sql, []),
    followups: ['كام أوردر جاهز للاستلام؟', 'فيه أوردرات متأخرة؟']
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
  const out = rows.map(r => [r.status || 'بدون حالة', r.n + ' أوردر']);
  return pack({
    understood: 'أوردرات ' + PERIOD_LABEL[ctx.period],
    title: 'أوردرات ' + PERIOD_LABEL[ctx.period],
    value: String(total), unit: 'أوردر',
    caption: 'موزعة على الحالات كده',
    rows: out, sql: showSql(sql, params),
    followups: ['كام مبيعات النهاردة؟', 'كام أوردر جاهز للاستلام؟']
  });
}

function hDelivered(db, ctx) {
  const [lo, hi] = ctx.range;
  const sql = `SELECT COUNT(*) AS n, COALESCE(SUM(net_total),0) AS v
  FROM invoices
 WHERE status = ? AND date(COALESCE(delivered_at, invoice_date)) BETWEEN ? AND ?
   AND COALESCE(is_returned,0) = 0`;
  const params = [DONE_STATUS, lo, hi];
  const r = q1(db, sql, params) || { n: 0, v: 0 };
  return pack({
    understood: 'أوردرات اتسلمت ' + PERIOD_LABEL[ctx.period],
    title: 'اتسلم ' + PERIOD_LABEL[ctx.period],
    value: String(r.n), unit: 'أوردر',
    caption: 'بقيمة ' + money(r.v) + ' ج',
    rows: [], sql: showSql(sql, params),
    followups: ['كام أوردر جاهز للاستلام؟']
  });
}

function hTopCustomer(db, ctx) {
  let period = ctx.period;
  if (period !== 'month' && period !== 'week' && period !== 'lastmonth') period = 'month';
  const [lo, hi] = periodRange(period, ctx.today);
  const sql = `SELECT c.name AS name, COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS v
  FROM invoices i JOIN customers c ON c.id = i.customer_id
 WHERE i.invoice_date BETWEEN ? AND ? AND COALESCE(i.is_returned,0) = 0
 GROUP BY c.id ORDER BY v DESC`;
  const params = [lo, hi];
  const rows = q(db, sql, params);
  if (!rows.length) {
    return pack({
      understood: 'أحسن عميل ' + PERIOD_LABEL[period],
      title: 'أحسن عميل ' + PERIOD_LABEL[period],
      value: 'مفيش', unit: '', caption: 'مفيش فواتير في الفترة دي',
      rows: [], sql: showSql(sql, params),
      followups: ['كام مبيعات النهاردة؟']
    });
  }
  const best = rows[0];
  const out = [
    ['إجمالي اللي اتحسب', money(best.v) + ' ج'],
    ['عدد الأوردرات', best.n + ' أوردر']
  ];
  if (rows.length > 1) out.push(['بعده', rows[1].name + ' — ' + money(rows[1].v) + ' ج']);
  return pack({
    kind: 'name',
    understood: 'أحسن عميل ' + PERIOD_LABEL[period],
    title: 'أحسن عميل ' + PERIOD_LABEL[period],
    value: best.name, unit: '',
    caption: 'أكتر عميل صرف عندنا',
    rows: out, sql: showSql(sql, params),
    followups: ['مين عنده فلوس عندنا؟', 'كام مبيعات النهاردة؟']
  });
}

// فواتير الصنايعي اللي لسه مستنية تسعير من صاحب المحل
function hHeld(db, ctx) {
  const sql = `SELECT c.name AS name, i.invoice_number AS num, i.invoice_date AS d,
       (SELECT GROUP_CONCAT(ii.service_name, ' ، ') FROM invoice_items ii
         WHERE ii.invoice_id = i.id) AS items
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
 WHERE (COALESCE(i.is_held,0) = 1 OR COALESCE(i.needs_pricing,0) = 1)
   AND COALESCE(i.is_returned,0) = 0
 ORDER BY i.invoice_date ASC`;
  const rows = q(db, sql, []);
  const out = rows.slice(0, 5).map(r => [
    r.name || 'عميل نقدي', 'فاتورة ' + (r.num || ''),
    (r.items || 'من غير سعر') + (r.d ? ' — ' + arDate(r.d) : '')
  ]);
  if (rows.length > 5) out.push(['و' + (rows.length - 5) + ' فاتورة غيرهم', '', '']);
  return pack({
    understood: 'الفواتير المعلقة اللي مستنية تسعير',
    title: 'معلقة مستنية تسعير',
    value: String(rows.length), unit: 'فاتورة',
    caption: 'كتبها الصنايعي من الموبايل ومستنية صاحب المحل يحط السعر',
    rows: out, sql: showSql(sql, []),
    followups: ['كام أوردر جاهز للاستلام؟', 'كام أوردر تحت الشغل؟']
  });
}

const HANDLERS = {
  sales: hSales, receivables: hReceivables, late: hLate, ready: hReady,
  tailor: hTailor, expenses: hExpenses, net: hNet, advances: hAdvances,
  customers: hCustomers, progress: hProgress, orders: hOrders,
  delivered: hDelivered, top_customer: hTopCustomer, held: hHeld
};

function hHelp() {
  return {
    kind: 'help',
    understood: 'مش واضح',
    title: 'مش فاهم السؤال ده',
    value: '',
    unit: '',
    caption: 'اسألني بالمصري عن المبيعات، المصاريف، فلوس العملاء، المتأخرات، أو شغل الصنايعية.',
    rows: [],
    sql: '',
    followups: SUGGEST.slice(0, 4)
  };
}

// ─── المدخل ──────────────────────────────────────────────────────────────────

function ask(db, question, opts) {
  const today = (opts && opts.today) ? new Date(opts.today) : new Date();
  const n = norm(question);
  if (!n) return hHelp();

  let period = 'today';
  for (const [name, pats] of PERIODS) {
    if (pats.some(p => p.test(n))) { period = name; break; }
  }
  const ctx = { db, period, today, range: periodRange(period, today) };
  for (const intent of CHAIN) {
    if (RULES[intent].some(p => p.test(n))) {
      try {
        return HANDLERS[intent](db, ctx);
      } catch (err) {
        return {
          kind: 'error', understood: 'حصلت مشكلة وأنا بجيب الرقم',
          title: 'مش قادر أجيب الرقم ده', value: '', unit: '',
          caption: String(err && err.message ? err.message : err),
          rows: [], sql: '', followups: SUGGEST.slice(0, 3)
        };
      }
    }
  }
  return hHelp();
}

function suggest(db) {
  let shop = '';
  try {
    const r = db.prepare('SELECT company_name FROM company_settings WHERE id = 1').get();
    shop = (r && r.company_name) || '';
  } catch (e) { shop = ''; }
  return { questions: SUGGEST.slice(), shop, today: arDate(isoDay(new Date())) };
}

module.exports = { ask, suggest, norm, periodRange, SUGGEST, READY_STATUSES };
