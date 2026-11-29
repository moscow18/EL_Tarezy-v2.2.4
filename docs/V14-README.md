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
