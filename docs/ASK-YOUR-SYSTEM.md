# اسأل نظامك — Ask your system

Questions in Egyptian Arabic, answered from the shop's own database, inside the program.
No internet, no API key, no paid service, no new dependency: it is SQLite reads and a set of
Arabic keyword rules, all local.

## Where it lives

| What | File |
| --- | --- |
| Matching + answers + the SQL behind each one | `database/ask.js` |
| IPC (`ask:question`, `ask:suggest`) | `database/db.js` (inside `setupIpcHandlers`) |
| The page | `renderer/ask.html` + `renderer/js/ask.js` |
| Way in | rail icon in `renderer/js/shell-v14.js` ("اسأل نظامك"), next to التقارير |
| Tests | `tests/ask.test.js`, `tests/ask-shop.test.js`, fixture `tests/fixtures/ask-shop.js` |

## How an answer is produced

1. The question is normalised: tashkeel and tatweel removed, أ/إ/آ → ا, ة → ه, ى → ي,
   Arabic-Indic digits → Latin, punctuation dropped.
2. A period is picked from the words: النهاردة / امبارح / آخر 7 أيام / آخر 30 يوم / الشهر ده /
   الشهر اللي فات / السنة دي / من الأول.
3. Names in the question are resolved against the database: a tailor, a customer or a service.
   A name must match in full (a shared first name like «محمد» never decides on its own).
4. The intent is scored from its keyword list — 40 intents, each with the shop's own vocabulary
   plus the usual misspellings. Two passes: first exact words, and only if nothing matched, a
   second pass that forgives one wrong letter («اوورد» → «اوردر», «مبعات» → «مبيعات»).
5. The handler runs a real `SELECT` on `el-tarzy.db` and returns the figure, the rows under it,
   the words it was understood as, and the statement itself.
6. The page shows the figure, then «سألت عن: …» and «شوف الاستعلام» with the SQL.

The SQL shown is the SQL that ran: `showSql()` fills the parameters into the displayed text, and
`q()` refuses anything that is not a `SELECT`/`WITH`. Nothing in this feature writes to the shop's
database; the tests assert row counts and `total_changes()` do not move, and that a question
written to look like SQL (`DELETE FROM invoices`) stays text and answers with the help card.

## No dead end

When nothing matches, the answer is not a blank «مش عارف»:

- the three nearest questions it did understand, one tap each;
- «شوف كل الأسئلة» — the full catalogue, grouped (الفلوس والحسابات، الأوردرات والفواتير،
  الناس والخياطين، الورشة والإعدادات), every entry answerable.

The catalogue is also a button in the page header («كل الأسئلة»). A test runs every question in
it and fails if any of them does not answer.

Questions of opinion («رأيك في الشغل الشهر ده»، «أعمل إيه عشان أزوّد المبيعات») are answered with
the truth: this reads numbers, it has no opinion. It says so and offers the numbers that help.

## What it can answer

**الفلوس والحسابات** — مبيعات، صافي اليوم، قائمة الدخل/الأرباح، مصاريف، أعلى أنواع المصروفات،
إيرادات، الخزينة/الدرج/فودافون كاش/إنستا باي، فلوس العملاء، فلوس الموردين، المشتريات، السلف،
المرتبات، الخصومات، الحوافز.

**الأوردرات والفواتير** — عدد الأوردرات بالحالات، جاهز للاستلام، متأخرات، تحت الشغل،
فواتير معلقة مستنية تسعير، اللي اتسلم، مواعيد استلام النهاردة، المستعجل (إكسبرس)، المرتجعات،
وفاتورة واحدة برقمها بتفاصيلها وعناصرها.

**الناس والخياطين** — أحسن خياط، شغل كل خياط، عدد الموظفين، الحضور والغياب، الإجازات، العهد،
أحسن عميل، عدد العملاء، كشف حساب عميل بالاسم، النقاط.

**الورشة والإعدادات** — الخدمات والأصناف وأسعارها، سجل العمليات، آخر نسخة احتياطية، الشيفت
وفرق الكاش، رسائل العملاء في التطبيق.

## Definitions (deliberately the same numbers the shop already sees)

- **مبيعات اليوم** = `SUM(net_total)` of that day's invoices with `is_returned = 0` — the home hero's rule.
- **صافي اليوم** = the daily report's own formula: (paid on the day's invoices + revenues)
  − (expenses + returns) − (advances + salaries).
- **قائمة الدخل** = the reports page's income statement: sales + other revenue
  − (cost of items + returns + expenses + salaries paid that month).
- **فلوس العملاء** = `SUM(remaining)` where `remaining > 0`, skipping returned and held invoices.
- **متأخر** = `pickup_at` has passed and the order is neither delivered nor waiting for the customer
  (a finished order sitting on the shelf is «جاهز للاستلام», not late work).
- **جاهز للاستلام** = status `في انتظار الاستلام` / `جاهز للاستلام` / `جديدة` (all three exist in real databases).
- **تحت الشغل** = `تحت الشغل` / `استلام الطلب` / `قيد التنفيذ`.
- **معلقة** = `is_held = 1` or `needs_pricing = 1`: a craftsman's unpriced invoice waiting for the owner.
- **أحسن خياط** = delivered invoices in the period, grouped by `tailor_id`; a named tailor with no
  delivered work in the period reports his open work instead of a bare «مفيش».
- **رسائل العملاء الجديدة** = the same count as the badge on the home screen.

## Permission

Two layers, both enforced in the main process. No new permission model: every question is
gated on the capability that already governs that data elsewhere in the program, so what
someone can ask is what they could already see by opening the same screen.

**Layer 1 — the page and the IPC.** `reports.view`, the same capability as التقارير. The rail
icon and the page are hidden without it, and `ask:question` / `ask:suggest` refuse before the
engine is called. A cashier and a craftsman therefore have no page and no answers.

**Layer 2 — each question type.** `ask.js` never runs a handler whose capability the caller
lacks, and the check happens before any SQL is built (`tests/ask-permissions.test.js` counts
`prepare()` calls and expects zero for a refused question).

| Capability | Questions |
| --- | --- |
| `reports.view` | مبيعات، صافي، أوردرات بالحالات، جاهز للاستلام، متأخرات، تحت الشغل، معلقة، اتسلم، مواعيد الاستلام، إكسبرس، مرتجعات، فاتورة برقمها، أحسن خياط، شغل كل خياط، أحسن عميل، الشيفت |
| `reports.profit` | قائمة الدخل والأرباح |
| `finance.view` | مصاريف، أعلى أنواع المصروفات، إيرادات، الخزينة/الدرج/فودافون/إنستا باي، المشتريات، فلوس الموردين، الموردين |
| `finance.salaries` | المرتبات، الخصومات، الحوافز |
| `hr.view` | عدد الموظفين، الحضور والغياب، الإجازات، العهد، السلف |
| `customers.view` | عدد العملاء، فلوس العملاء، كشف حساب عميل، النقاط |
| `services.view` | الخدمات والأصناف وأسعارها |
| `audit.view` | سجل العمليات |
| `backup.run` | آخر نسخة احتياطية |
| `appchat.view` | رسائل العملاء في التطبيق |

What that means for the four roles the program has:

- **مالك** — everything.
- **مدير** — everything except المرتبات والخصومات والحوافز (`finance.salaries`), which the Dec 20
  role policy denies him even though he can open التقارير. Asking any of them answers
  «مش مسموح لك بالسؤال ده» and offers what he can ask.
- **كاشير** — no page and no answers: the page needs `reports.view`, which the role no longer
  grants, and the IPC refuses.
- **خياط** — same: no page, no answers.

A mixed answer is split rather than leaking: «عدد الموظفين» shows names, roles and whether they
are active, and the salary column and `monthly_salary` in the SQL appear only for a caller with
`finance.salaries`.

Restricted questions are hidden everywhere the UI advertises data: the suggestion chips, the
nearest-three suggestions after an unmatched question, and the full catalogue are all filtered by
the same capability. A manager never sees «حسابات الرواتب» in his list of what he can ask.

## Adding a question

Add an entry to `INTENTS` in `database/ask.js`: an `id`, a `group`, a `weight` (higher wins a tie),
`keys` (normalised Arabic — ة → ه, أ → ا — including how the shop actually says it and the usual
misspellings), `examples` (these become the catalogue and the "nearest three"), and a `run` that
returns `pack({...})` with the SQL it ran. Keep the SQL read-only and let `showSql` fill the values
so the page shows what actually ran. Then add the question to `tests/ask.test.js` — a test fails
if any intent has no case.

## Tests

```
node tests/ask.test.js              # 44 answers on a fixed shop, 45 phrasings, catalogue, read-only
node tests/ask-permissions.test.js  # owner, manager, cashier, craftsman: what each gets and is refused
node tests/ask-shop.test.js         # login, roles through the IPC, the real migrated database, shown SQL re-run
```

`better-sqlite3` is built for Electron in this repo; if plain `node` cannot load it, run the files
with `npx electron tests/<file>.test.js`.
