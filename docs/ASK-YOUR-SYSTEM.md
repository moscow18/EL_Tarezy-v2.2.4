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
| Tests | `tests/ask.test.js`, `tests/ask-shop.test.js` |

## How an answer is produced

1. The question is normalised (tashkeel, أ/إ/آ → ا, ة → ه, ى → ي, Arabic-Indic digits → Latin).
2. A period is picked from the words: النهاردة / امبارح / آخر 7 أيام / الشهر ده / الشهر اللي فات.
3. The intent is picked from an ordered keyword chain (the specific one first: معلقة → متأخر →
   جاهز للاستلام → سلف → خياط … then مبيعات and أوردر).
4. The handler runs a real `SELECT` on `el-tarzy.db` and returns:
   the figure, the rows under it, the words it was understood as, and the statement itself.
5. The page shows the figure, then under it «سألت عن: …» and «شوف الاستعلام» with the SQL.

The SQL shown is the SQL that ran: `showSql()` fills the parameters into the displayed text, and
`q()` refuses anything that is not a `SELECT`/`WITH`. Nothing in this feature writes to the shop's
database; the two tests assert row counts and `total_changes()` do not move.

## What it can answer

مبيعات، فلوس العملاء، أوردرات متأخرة، جاهز للاستلام، تحت الشغل، فواتير معلقة مستنية تسعير،
أحسن خياط، أحسن عميل، مصاريف، صافي اليوم، السلف، عدد العملاء، أوردرات الفترة وحالاتها،
والأوردرات اللي اتسلمت.

## Definitions (deliberately the same numbers the shop already sees)

- **مبيعات اليوم** = `SUM(net_total)` of that day's invoices with `is_returned = 0` — the home hero's rule.
- **فلوس العملاء** = `SUM(remaining)` where `remaining > 0`, skipping returned and held invoices.
- **متأخر** = `pickup_at` has passed and the order is neither delivered nor waiting for the customer
  (a finished order sitting on the shelf is counted in «جاهز للاستلام», not as late work).
- **جاهز للاستلام** = status `في انتظار الاستلام` / `جاهز للاستلام` / `جديدة` (all three exist in real databases).
- **صافي اليوم** = the daily report's own formula: (paid on the day's invoices + revenues)
  − (expenses + returns) − (advances + salaries).
- **أحسن خياط** = delivered invoices in the period, grouped by `tailor_id`; if the period has none it
  says so and falls back to all-time, with the caption saying which.
- **معلقة** = `is_held = 1` or `needs_pricing = 1`: a craftsman's unpriced invoice waiting for the owner.

## Permission

`reports.view` — the same capability that opens التقارير. The owner has everything, the manager has
it, the cashier does not, so a cashier asking for the shop's takings is refused by the main process
before any SQL runs (the page also blocks itself, like every other page in the shell).

## Adding a question

Add a regex set to `RULES`, put its name in `CHAIN` in the right priority position, and write a
handler that returns `pack({...})` with the SQL you ran. Keep the SQL read-only and let `showSql`
fill the values so the page shows what actually ran.

## Tests

```
node tests/ask.test.js        # every intent against a fixed dataset, and read-only checks
node tests/ask-shop.test.js   # login + permission + the real migrated database, shown SQL re-run
```

`better-sqlite3` is built for Electron in this repo; if plain `node` cannot load it, run the files
with `npx electron tests/<file>.test.js`.
