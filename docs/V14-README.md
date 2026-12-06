# El Tarezy V14 redesign (branch redesign-v14)

Never merge into main before testing on your real data copy.

## Run
1. `npm install` then `npx electron-rebuild` (better-sqlite3), then `npm start`.
2. The first start migrates your existing database to v20. Additive only: no tables or columns removed. Back up `el-tarzy.db` first anyway (Settings > backup).
3. The craftsman and customer apps are served by the program on port 3737: `http://<shop-pc-ip>:3737/worker.html` and `/customer.html`. Phones must be on the same Wi-Fi (or use a tunnel). Allow port 3737 in the Windows firewall.

## What changed
- Every invoice needs a tailor. HR > employee > "تفعيل تطبيق الصنايعي" creates a code and PIN (shown once, can be sent by WhatsApp). Stopping access, disabling or deleting the employee locks the phone out on the very next request.
- Craftsman invoices have no prices. They appear in POS under "من الصنايعية"; the owner prices them, then opens them in POS. The QR printed on the phone stays valid.
- QR per invoice. A scan in the craftsman app (invoice and customer must match) moves the order to "جاهز للاستلام" and notifies the customer in the app and chat.
- Loyalty: 1 point per 10 EGP of net total. Defaults 500 = 10%, 1000 = 20%. Edit in Settings > نقاط الولاء. Returns reverse earned points.
- V14 flat theme: styles/v14.css.

## Tests (dummy data only)
- `node tests/v14-api.test.js`
- `node tests/migration-flow.test.js <empty-folder-with-a-copy-of-an-old-el-tarzy.db>`

## Known gaps
- Not yet run in a live Electron window by the builder. Please test on a copy.
- Pixel match to the mockups is approximate.
- History reprints do not show the QR.
- Loyalty extras from the design notes (2000 = 30%, expiry, silver/gold) are not built; they need your confirmation.

## App shell and pages (home rebuild)
- **Home** (`renderer/main-dashboard.html` + `js/home-v14.js`): icon rail, top pill nav, greeting, five clickable cards with drill-downs (running-balance tables with from/to/type filters), one coral hero (today's sales, % vs yesterday, progress to target), 8-day sales line chart, latest invoices, quick actions. Old IDs and handlers kept (shift, roles, trial banner, attendance, cash drawer, WhatsApp badges).
- **Daily target**: uses the `daily_sales_target` setting if present, otherwise the average of the last 7 days. No settings field for it yet.
- **Inner pages** (`js/shell-v14.js`): POS, returns, customers, finance, services, HR, reports, daily report, settings and chat get the same rail and pill nav. The page content is moved into the shell, not rewritten, so existing behavior is unchanged. Side section menus (HR, finance, settings) render as underlined tabs.
- **Modals and dialogs**: flat, centered, 22px radius, light dim (`styles/v14.css`).
- Preview tooling: headless Chrome with a stubbed `window.db` only. Not yet run inside Electron.

## Later additions
- **HR tailors table**: HR page shows a tailors table (code, app access, last login, invoices today) with reset PIN, stop/enable and delete, plus an add-tailor card that creates the employee and grants app access in one step. Reset PIN keeps the code and issues a new PIN.
- **POS**: white totals card, grey action buttons with black primaries, white service cards with coral prices, flat header, and a customer points card (balance, tier or points left to the next tier, points this invoice earns).
- **Daily report**: flat tables on screen. Print (A4/thermal), PDF and WhatsApp-to-admin logic is unchanged.

## How to test on a copy of your data
1. Close the program. Copy the whole data folder (the one holding `el-tarzy.db`) to a new folder, for example `C:\tarzy-test`.
2. Run the branch against that copy only (set the user data folder to the copy, or install the branch on another PC and restore a backup there).
3. Check in this order: start, add a tailor and log in on the craftsman app, create a craftsman invoice, price it in POS, scan its QR, sell with a customer who has points, open the daily report and print.
4. Keep the original folder untouched until you are happy.

## Test mode (built in, fail closed)
Set `ELTARZY_DATA_DIR=<folder>` (or `--data-dir=<folder>`) and the program uses only that folder. `run-on-copy.bat` does this for `C:\tarzy-test`.
- If the folder is the real data folder, or cannot be set, the program shows an error and exits. It never falls back to the real data.
- WhatsApp (Cloud API and WebJS), the webhook server and the tunnel are not started, and send functions return an error. Outside HTTP/HTTPS/fetch calls are blocked and Chromium can only reach this computer. The test copy therefore runs offline.
- A black "TEST MODE" bar shows at the top of every page.
- Close the original program first (both use port 3737).

## Express surcharge and pickup appointment (Dec 6, 2026)

Two fields on the invoice, both additive migrations (`invoices.express_percent`,
`invoices.express_amount`, `invoices.pickup_at`, `company_settings.default_turnaround_hours`).
Old invoices keep working: no appointment means no printed line, no surcharge means nothing added.

**Express (مستعجل).** A control on the POS screen: عادي / +50% / +100%. Nothing is added unless
one of the two percentages is picked. The surcharge is computed on the amount **after** discounts
and stored as an amount, so changing a rate later never re-prices an old invoice.
Example: 200 invoice, 20 discount -> 180; +50% -> +90; net 270. The printed receipt does **not**
itemise it: an express invoice prints the word `EXPRESS` at the top, under the shop name, and the
total carries the increase silently (his instruction, Dec 6). The percent and the amount stay on
the invoice row, show in the POS strip and in a `مستعجل` column in the sales report. It rides
through suspended invoices. Express is not shown in the customer app; the customer sees the total.

**Pickup appointment (موعد الاستلام).** Date and time on the invoice, prefilled with the invoice
time plus `company_settings.default_turnaround_hours` (48 by default), editable and clearable.
Printed on the receipt under the date as `موعد الاستلام: 09/12/2026 - 06:45 م`. It is **internal**:
it is never mirrored to the customer app and never sent to the customer. The sales report shows it
in its own column so the counter can see what is due when.

**Dates.** Native date inputs follow the app locale, now pinned to en-GB in `main.js`, so every
date field reads day/month/year and times read 24-hour, matching the receipt and the report.

**Settings.** "مدة التنفيذ الافتراضية" in Settings > إعدادات الفاتورة sets the default turnaround in
hours (48 by default), used to prefill each new invoice's pickup appointment.

Tests: `node tests/invoice-fields.test.js` (storage, defaults, idempotent migration) and the
existing `node tests/v14-api.test.js`.
