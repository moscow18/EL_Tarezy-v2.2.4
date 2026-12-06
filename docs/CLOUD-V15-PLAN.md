# V15 — hosted customer app + Supabase mirror (design)

Stage 0 document. No code, no cloud resources, nothing changed on the shop machine.
Scope: the **customer** app only. The tailor (craftsman) app stays on the shop LAN.

---

## 0. Decision

**Local-first.** SQLite on the shop PC stays the source of truth for everything the shop does.
Supabase holds a mirror of the customer-facing slice only, and it is the only thing the customer
app reads. One writer per table, so there is no merge logic and no conflict class.

Rejected: cloud-only. With the database in the cloud, a dropped connection stops invoicing,
payments and shift close. Not acceptable for a shop handling cash.

---

## 1. Data boundary

**Never leaves the PC** (stays in SQLite, not mirrored, not sent):
`users`, `login_sessions`, `audit_log`, `shifts`, `treasury`, `expenses`, `expense_types`,
`revenues`, `purchases`, `purchase_items`, `suppliers`, `partners`, `returns`, `return_items`,
`attendance`, `leaves`, `advances`, `deductions`, `incentives`, `salary_payments`, `custody`,
`invoice.notes`, `employees.password`, `employees.app_pin_hash`, `whatsapp_settings`,
`whatsapp_template_map`, `company_settings.wa_*`.

**Goes to the cloud** (customer-facing slice):
customers (name, phone, points), invoices (customer-facing fields), invoice items (name, qty),
tailor name for display, loyalty settings/tiers/ledger, customer notifications, app chat,
customer login credentials (hash only, in a table no client can read).

---

## 2. Table mapping

| Local (SQLite) | Cloud table | Fields mirrored | Notes |
|---|---|---|---|
| — | `shops` | shop_id, name, phone, logo_url, app_slug, ready_statuses, created_at | one row per shop |
| `customers` | `customers` | id (uuid), shop_id, local_id, name, phone, phone_norm, points_balance, is_deleted, updated_at | `phone_norm` = digits only, used to link a signup to an existing local customer |
| `invoices` | `invoices` | id (uuid), shop_id, local_id, invoice_number, customer_id, tailor_name, invoice_date, status, ready_at, delivered_at, net_total, amount_paid, remaining, is_held, needs_pricing, points_earned, points_redeemed, updated_at, is_deleted | `notes` excluded |
| `invoice_items` | `invoice_items` | id (uuid), invoice_id, service_name, quantity, total, position | `sell_price` excluded in v1 (open decision 1) |
| `employees` | (embedded) | tailor name only, inside `invoices.tailor_name` | no employee table in the cloud, no codes, no PIN hashes |
| `customer_accounts` | `customer_credentials` | customer_id, phone, pass_hash, created_at | RLS: no client access at all; edge function only |
| `customer_notifications` | `customer_notifications` | id (uuid), shop_id, customer_id, invoice_id, title, body, read, created_at | `read` is written by the customer, pulled by the shop |
| `app_chat` | `app_chat` | id (uuid), shop_id, customer_id, from_shop, body, client_id (unique), created_at | `client_id` makes retries idempotent |
| `loyalty_settings` | `loyalty_settings` | shop_id, enabled, egp_per_point | |
| `loyalty_tiers` | `loyalty_tiers` | shop_id, points_required, discount_percent | |
| `loyalty_ledger` | `loyalty_ledger` | id (uuid), shop_id, customer_id, invoice_id, kind, points, note, created_at | |
| — | `shop_sync` | shop_id, last_push_seq, last_pull_cursor, last_seen_at, app_version | health panel reads this |
| — | `change_log` | seq (bigserial), shop_id, table_name, row_id, op | pull cursor source |

Two status strings exist in the app today: `في انتظار الاستلام` (POS, `reports.js`) and
`جاهز للاستلام` (tailor scan, `constants.js`). Both count as ready. `shops.ready_statuses`
carries the list so the cloud and the PWA agree without hardcoding.

---

## 3. ID strategy

- Shop-owned rows keep their integer ids. Each mirrored table gets an additive `cloud_id TEXT`
  column, filled once with `crypto.randomUUID()` the first time the row is queued.
- Cloud primary keys are those UUIDs. `(shop_id, local_id)` is unique for back-mapping.
- Cloud-created rows (a signup) get a UUID in the cloud. On pull, the shop looks for an existing
  customer by `phone_norm`; if found it links, otherwise it inserts a new `customers` row and
  stores the UUID. No duplicate customers from a signup.
- Chat: every shop message carries a `client_id` UUID generated in Electron; the cloud has a
  unique index on it, so a retried batch cannot post the same message twice.
- **Deletes are soft** (`is_deleted`). A restored SQLite backup must never erase a cloud row.

---

## 4. Sync protocol

**Push (shop → cloud)**
- SQLite triggers `AFTER INSERT` / `AFTER UPDATE` on the mirrored tables write into
  `sync_queue(seq, table_name, row_cloud_id, op, payload, created_at)`.
  Triggers, not application hooks: every write path (IPC handlers, renderer, POS, tailor app)
  is captured without editing any business logic. Deletes are updates of `is_deleted`.
- Worker in the Electron main process: every 20 s, and on demand from the panel. Takes up to
  200 queue rows in `seq` order, posts them to the `sync-push` edge function with header
  `X-Shop-Token` (per-shop random secret; only its hash is stored in `shops`). The server applies
  the batch in one transaction and returns `applied_seq`; the client deletes queue rows ≤ that.
- Idempotent upsert on `cloud_id`, so a crash after apply but before ack is harmless.

**Pull (cloud → shop)**
- `sync-pull?cursor=<last_pull_cursor>` returns `change_log` rows after the cursor (max 200) plus
  the new cursor. Client applies `INSERT OR REPLACE` locally, then stores the cursor.
- Pull covers: new customer signups, customer chat messages, notification read flags.

**Rules**
- Push before pull, always.
- Cursors and cloud timestamps come from the server clock. The device clock never sets a cursor.
- Backoff 5 s → 15 s → 60 s → 5 min → 15 min while offline. The queue lives on disk, so a week
  offline is fine.
- Backfill of existing data uses the same code path with a `backfill=1` flag walking rows by id.

---

## 5. Auth and RLS

Implemented as **deny-all RLS plus token-checked functions**, not per-row policies with a custom JWT.
Reason: no JWT signing secret to hold, and a client cannot reach a table at all, not even its own
rows through a miswritten filter.

- Every table has RLS on and **no policies**, and `anon` / `authenticated` have no table grants.
  The public API exposes functions only.
- Customer signup and login are functions (`cust_signup`, `cust_login`): bcrypt check with
  `pgcrypto`, existing hashes import unchanged, nobody resets a password. They return a random
  32-byte session token; only its SHA-256 is stored, with a 30-day expiry.
- Every customer function (`cust_me`, `cust_orders`, `cust_notifications`, `cust_chat_list`,
  `cust_chat_send`, `cust_points`) takes the token, resolves it to one customer id, and can only
  ever return that customer's rows.
- The shop talks to `shop_push` / `shop_pull` with its own per-shop sync token (random, hashed in
  `shops`). No `service_role` key on the shop PC, and the PWA never sees one either.
- `customer_credentials` is reachable only from inside the security-definer functions.
- Stage 1 gate: with two test customers, customer A's token must return zero rows of B.

## 6. Failure modes

| # | Event | Shop sees | Customer sees | Recovery |
|---|---|---|---|---|
| 1 | No internet at shop | everything works, queue grows, panel shows غير متصل | last synced data + timestamp | automatic on reconnect |
| 2 | Supabase outage / project paused | shop unaffected | cached shell, retry banner | automatic, alert in panel |
| 3 | Crash mid-push | nothing | nothing | batch re-sent, upsert dedupes |
| 4 | Old SQLite backup restored | rows re-pushed with older timestamps | possibly older state | "مزامنة كاملة" button; soft deletes prevent erasure |
| 5 | Customer signs up while shop offline | appears after next pull | works immediately | none needed |
| 6 | Same shop installed on two PCs | — | — | out of scope v1: one `shop_id` per PC, enforced by instance id in `app_config` |
| 7 | WhatsApp send fails (template rejected, 24h window, number not on WhatsApp) | delivery log shows the reason | in-app only | one retry, then flagged to the shop |
| 8 | Customer offline at pickup | — | WhatsApp arrives, in-app when back online | WhatsApp is the guaranteed channel |
| 9 | Duplicate or changed phone | shop row wins on name/phone | — | admin fix in cloud (v1) |
| 10 | Clock skew on the PC | ready_at uses the shop clock, as today | — | cursors stay server-side |
| 11 | Volume | a few thousand invoices/year is far below the 500 MB free tier | — | none |
| 12 | Privacy | — | A never sees B | RLS test at the stage 1 gate |

---

## 7. Stage gates

- **Stage 1** (cloud only, dummy data): RLS test with two customers passes; signup and login round
  trip works; `anon` cannot read anything.
- **Stage 2** (sync engine): on a copy of his data, all old invoices reach the cloud, a new invoice
  lands within 30 s, a disabled tailor is reflected, and killing the network mid-sync leaves no
  duplicates.
- **Stage 3** (hosted PWA): installs on a real Android and iPhone over HTTPS, offline shell shows
  the last data, a queued message sends on reconnect.
- **Stage 4** (notifications): one status change produces both channels within seconds, on his own
  test number only.
- **Stage 5** (rollout): kill switch returns the app to pure local, docs updated, QR flyer carries
  the hosted link.

---

## 8. Open decisions

1. **Decided (Dec 6):** the customer app shows the invoice total only. No line prices leave the PC.
2. Closed-app notification: Web Push (Android fine, iOS needs the app installed on 16.4+) or in-app
   only, with WhatsApp as the guaranteed channel?
3. **Decided (Dec 6):** free `*.vercel.app` link, no custom domain.
4. **Decided (Dec 6):** start on the Supabase Free plan, move to Pro ($25/mo, never pauses) before
   real use.
5. Move the tailor app to the cloud later? Out of scope now.
