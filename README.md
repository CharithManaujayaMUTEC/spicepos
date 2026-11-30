# SpicePOS

Offline-first point of sale for a two-branch spice shop. React + Vite (PWA) frontend, Vercel serverless API, PostgreSQL.

## How it works

- **No hard-coded data.** Nothing is baked into the code; the optional seeder reads credentials from environment variables and products from a CSV. Without those, the first visit shows a setup wizard (admin account + first branch). Branches, roles, users, categories, products and stock all live in the database. Catalogue data can be loaded from a file through the UI (**Products → Import CSV**); `data/products-notebook.csv` is the 20 products from your notebook (prices `0` - fill them in).
- **Offline mode.** Every sale and stock change is written to a local queue (IndexedDB) and applied to local stock instantly. The app pings `/api/health`; if the network drops it flips to *Offline mode* automatically and keeps selling. When the connection returns it uploads the queue in order, then refreshes the catalogue and stock. Each queued operation has a client-generated id and the server records applied ids, so a retry can never double-count a sale.
- **Installable.** The app shell is cached by a service worker, so it opens with no network (after one online visit). Install it from the browser menu on the Android phone / desktop.
- **Permissions.** Roles hold permission keys (`shared/permissions.js`); users get a role and optionally a single branch. Enforced on the API and used to hide UI. Manage under **Users** and **Access**.
- **Receipts.** *Place order* opens a receipt; **Print** uses the OS print dialog (58/80 mm layout). A printer-driven RJ11 cash drawer opens when the printer prints.
- **Barcode scanners.** They type like a keyboard: scan into the POS search box (it autofocuses); an exact barcode or product-code match is added to the order.

## Finance & costs

- **Expenses** page: record costs (rent, salaries, electricity…) with your own categories, per branch or *shared* across branches.
- **Finance** page: revenue, cost of goods, gross profit, expenses and net profit, with a trend chart (revenue / costs / profit on one axis, table view available), a "where each rupee goes" split, expenses by category, most profitable products and a branch comparison.
- Cost of goods uses each product's **cost price** (Products page), captured at the moment of sale so later cost changes don't rewrite history. Products with no cost price trigger a warning because profit would be overstated.
- Branch-restricted users only see their own branch's figures; shared costs appear only in the all-branches view.
- Permissions: `finance.view`, `finance.manage` (assign them to roles under **Access**).

## Run locally

```bash
npm install
cp .env.example .env        # DATABASE_URL=mysql://root:password@localhost:3306/spicepos
npm run db:migrate          # creates tables (also auto-runs on first request)
npm run dev                 # web on :5173, API on :3001
```

Requires MySQL 8.0.16+ (uses expression defaults and CHECK constraints). `.env` is git-ignored.

## Deploy to Vercel

Vercel cannot reach a MySQL running on your own PC, so deployment needs a **hosted MySQL 8** database.

### 1. Create the database
Use any MySQL 8.0.16+ host (for example Aiven, Railway, or a MySQL server on your own VPS/hosting). Create a database named `spicepos` and note the connection string `mysql://USER:PASSWORD@HOST:PORT/spicepos`. The host must accept connections from the internet (Vercel uses changing IPs).
Hosted databases use TLS: paste the provider CA certificate into `DB_SSL_CA` (preferred), or set `DB_SSL_INSECURE=true`.

### 2. Import the repo in Vercel
Vercel -> Add New Project -> import this GitHub repo (Vite is auto-detected). The build runs `npm run vercel-build`, which automatically:
1. creates / upgrades all tables (`scripts/migrate.js`),
2. **runs the seeder** (`scripts/seed.js`),
3. builds the app.

### 3. Set environment variables (Project -> Settings -> Environment Variables)
| Variable | Purpose |
|---|---|
| `DATABASE_URL` | `mysql://USER:PASSWORD@HOST:PORT/spicepos` |
| `JWT_SECRET` | long random string |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_NAME` | the administrator account the seeder creates |
| `BRANCHES` | e.g. `Branch 1:B1,Branch 2:B2` |
| `SEED_PRODUCTS_FILE` | optional, `data/products-notebook.csv` |
| `DB_SSL_CA` or `DB_SSL_INSECURE` | TLS settings for the hosted DB |

Deploy, then sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

The seeder is **idempotent**: it only seeds an empty database, never overwrites an existing password, and does nothing on later deploys. Change the admin password afterwards under **Users**. If the `ADMIN_*` variables are not set, the first-run setup page is shown instead.

## Offline limits (by design)

- Works offline: selling, stock adjustments, viewing the catalogue and local order history, reprinting receipts.
- Needs internet: first sign-in on a device, user/role/branch/product management, voiding orders, dashboard.
- If the server rejects a queued op (e.g. a product deleted meanwhile) it shows a red banner with Retry / Discard.
- Stock can go negative if two branches/devices oversell before syncing; it is flagged red in Inventory.

## Product pictures & barcodes

- **Pictures:** the seeder loads a picture for every product from the `image` column of the CSV (`/products/*.svg`, illustrations generated by `node scripts/gen-art.mjs`). In **Products -> Edit** you can upload your own photo; it is resized in the browser and stored in the database. Re-running the seeder only fills products that have no picture and never overwrites uploads.
- **Barcodes:** every product can print a **Code 128** label (select products -> *Print barcodes*, or the barcode icon on a row). Choose roll labels (50x30 / 40x25 mm) or an A4 label sheet. A product without a barcode uses its product code, so scanning it adds the item in the POS. *Generate* in the edit form creates a valid EAN-13.
- **Scanning in the POS:** USB/Bluetooth scanners behave like a keyboard. They work with the search box focused or anywhere on the POS page.

## Prices (seeded values are estimates)

`data/products-notebook.csv` carries a starting **price per kg** for each product. These are **estimates** (Sri Lankan retail range, late 2026), not quotes from a supplier - check them against your own buying and selling prices before trading. Products 014 and 019 have unconfirmed names and are left at 0. The seeder fills a price only while it is still 0, so prices you change in the app are never overwritten. Cost prices are left at 0 on purpose: enter your real buying costs so Finance can show true profit.

## Image credits

Product photos in `public/products/*.jpg` are from [Wikimedia Commons](https://commons.wikimedia.org/) under Creative Commons licences (CC0 or CC BY-SA 2.0 / 3.0 / 4.0), resized to 640x480. Per-image title, author, licence and source link: [`data/image-credits.csv`](data/image-credits.csv). CC BY-SA requires keeping this attribution if you redistribute the images. Product 019 uses a generated illustration. Other illustrations: `scripts/gen-art.mjs`.

## Holding, add-ons, returns, expiry and the activity log

- **Hold orders** (POS): park the current cart (optionally named) and serve someone else; resume or delete it from *Held orders*. Held orders live on the device that parked them. Holding/resuming is recorded in the activity log.
- **Add items to a billed order**: Orders -> open an order -> *Add items*. The POS opens in add-on mode; only the new items are charged, the order total grows and the order history shows an "items added" entry. Needs the `orders.amend` permission. Works offline.
- **Returns**: Orders -> open an order -> *Return items*. Pick the quantity per line (grams for weighed items), choose the refund method and whether the goods go back to stock (untick for damaged goods). The refund is pro-rated for any order discount; Dashboard and Finance show revenue net of refunds. Needs `orders.return`. Works offline.
- **Batches & expiry**: every stock receipt (Inventory -> *Receive stock*) is a batch with its own expiry date. Each product has a *shelf life (days)* that pre-fills the expiry date, and a *warn before expiry (days)* window (default 30). Sales always take the batch that expires first and never from expired batches; expired stock is excluded from the POS stock count and can be written off per batch.
- **Expiry alarm**: a bell in the top bar (red = expired, amber = close to expiring), a banner/strip, "Exp in 12d" chips on POS cards, and a *Batches & expiry* tab in Inventory. All computed from the local cache, so it works offline.
- **Activity log** (Admin -> Activity, `logs.view`): append-only record of sign-ins (including failed attempts), billing, add-ons, returns, voids, stock receipts/adjustments/write-offs, holds, product/user/role/branch/expense changes. Filter by date, user, type, branch; search; export CSV. Nothing in the app can edit or delete log entries.
- Starting shelf lives and warning windows in `data/products-notebook.csv` are typical-value assumptions (e.g. ground spices 6-12 months, whole spices 2 years) - adjust them to what your suppliers state.

## Shifts, cash drawer and sales analytics

- **Shifts** (`shifts.operate`): the shift button in the top bar opens a shift with an opening cash float, pauses it for lunch/breaks (the POS locks and break time is not counted as working time), records **cash in / cash out** with a reason, and closes it by counting the drawer. Close compares the counted cash with the expected cash (float + net cash sales + cash in - cash out) and shows a printable end-of-shift report with the difference. Users with `shifts.operate` can only sell while their shift is running; roles without it sell as before. All shift actions work offline and sync later (the expected-cash figure is calculated by the server once synced).
- **Cash drawer**: the *Drawer* button on the POS records a "no sale" opening with a reason in the activity log and prints a small slip; a drawer wired to the receipt printer (RJ11) opens when the printer prints.
- **Shifts page** (`shifts.view` for all cashiers, otherwise own shifts): history with worked time, sales, expected vs counted cash and difference, timeline, orders per shift, CSV export, and `shifts.manage` can close a shift the cashier forgot.
- **Sales page** (`sales.view`): daily or monthly sales (stacked by cash/card/QR), busiest hours, day of the week, best-selling products, cashier and branch comparison, shift-wise sales and a transactions list. Filter by date range, cashier, payment type, and search a receipt number or product name. Refunds are counted on the date of the original sale; voided orders are excluded from shift cash.

## Recurring monthly costs

**Expenses -> Monthly recurring** holds costs that repeat every month (rent, internet, salaries). Each one has a day of the month (1-28), a branch (or shared) and an amount that can change over time: *Change amount* adds a new amount with the month it starts from, so earlier months keep the old figure and later ones use the new one. The cost is posted into Expenses automatically each month (tagged "monthly"), so Finance, profit and the category/branch breakdowns include it without any extra work. Finance also lists the current recurring costs and their monthly total. A generated month cannot be deleted - change or stop the recurring cost instead (stopping keeps past months). The cash drawer opens without printing: connect the receipt printer once on the **Drawer** page (Chrome/Edge, Web Serial or WebUSB) and the app sends the drawer-open command directly.
