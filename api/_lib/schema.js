// Column additions for databases created by an earlier version: [table, column, DDL].
export const COLUMN_MIGRATIONS = [
  // Expiry: each product has a typical shelf life; each stock receipt (batch) gets its own expiry date.
  ['products', 'shelf_life_days', 'ALTER TABLE products ADD COLUMN shelf_life_days INT NULL AFTER reorder_level'],
  ['products', 'expiry_alert_days', 'ALTER TABLE products ADD COLUMN expiry_alert_days INT NULL AFTER shelf_life_days'],
  // Returns / add-ons
  ['orders', 'returned_total', 'ALTER TABLE orders ADD COLUMN returned_total DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER total'],
  ['order_items', 'returned_qty', 'ALTER TABLE order_items ADD COLUMN returned_qty DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER qty'],
  ['order_items', 'restocked_qty', 'ALTER TABLE order_items ADD COLUMN restocked_qty DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER returned_qty'],
  ['order_items', 'added_at', 'ALTER TABLE order_items ADD COLUMN added_at DATETIME(3) NULL'],
  // Product picture: a static path (/products/001.svg) or an uploaded, resized data: URL.
  ['products', 'image', 'ALTER TABLE products ADD COLUMN image MEDIUMTEXT NULL AFTER reorder_level'],
  // Cost of the product at the moment of sale, so profit stays correct after later cost changes.
  // Shifts: every sale / refund is tied to the cashier shift it happened in.
  ['orders', 'shift_id', 'ALTER TABLE orders ADD COLUMN shift_id CHAR(36) NULL;; ALTER TABLE orders ADD INDEX orders_shift_idx (shift_id)'],
  ['order_events', 'shift_id', 'ALTER TABLE order_events ADD COLUMN shift_id CHAR(36) NULL;; ALTER TABLE order_events ADD INDEX order_events_shift_idx (shift_id)'],
  // Recurring costs (rent...): generated monthly into expenses, one row per month.
  ['expenses', 'recurring_id', 'ALTER TABLE expenses ADD COLUMN recurring_id CHAR(36) NULL;; ALTER TABLE expenses ADD COLUMN rec_period CHAR(7) NULL;; ALTER TABLE expenses ADD UNIQUE INDEX expenses_recurring_uq (recurring_id, rec_period)'],
  ['order_items', 'unit_cost', 'ALTER TABLE order_items ADD COLUMN unit_cost DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER unit_price'],
]

// Relational schema (MySQL 8). Idempotent - safe to run repeatedly.
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS branches (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    code        VARCHAR(16) NOT NULL UNIQUE,
    name        VARCHAR(150) NOT NULL,
    address     VARCHAR(255) NULL,
    phone       VARCHAR(40) NULL,
    active      TINYINT(1) NOT NULL DEFAULT 1,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS roles (
    id           CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    name         VARCHAR(100) NOT NULL UNIQUE,
    description  VARCHAR(255) NULL,
    permissions  JSON NOT NULL,
    is_system    TINYINT(1) NOT NULL DEFAULT 0,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS users (
    id             CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    username       VARCHAR(64) NOT NULL UNIQUE,
    full_name      VARCHAR(150) NOT NULL,
    password_hash  VARCHAR(100) NOT NULL,
    role_id        CHAR(36) NOT NULL,
    branch_id      CHAR(36) NULL,
    active         TINYINT(1) NOT NULL DEFAULT 1,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    last_login     DATETIME(3) NULL,
    FOREIGN KEY (role_id) REFERENCES roles(id),
    FOREIGN KEY (branch_id) REFERENCES branches(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS categories (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    name        VARCHAR(100) NOT NULL UNIQUE,
    sort_order  INT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS products (
    id             CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    code           VARCHAR(64) NOT NULL UNIQUE,
    barcode        VARCHAR(64) NULL UNIQUE,
    name           VARCHAR(200) NOT NULL,
    name_si        VARCHAR(200) NULL,
    category_id    CHAR(36) NULL,
    unit           VARCHAR(8) NOT NULL DEFAULT 'kg',
    price          DECIMAL(12,2) NOT NULL DEFAULT 0,
    cost           DECIMAL(12,2) NOT NULL DEFAULT 0,
    reorder_level  DECIMAL(14,3) NOT NULL DEFAULT 0,
    image          MEDIUMTEXT NULL,
    active         TINYINT(1) NOT NULL DEFAULT 1,
    updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
    CHECK (unit IN ('kg','pcs')),
    CHECK (price >= 0),
    CHECK (cost >= 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS stock (
    branch_id   CHAR(36) NOT NULL,
    product_id  CHAR(36) NOT NULL,
    qty         DECIMAL(14,3) NOT NULL DEFAULT 0,
    PRIMARY KEY (branch_id, product_id),
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS orders (
    id              CHAR(36) NOT NULL PRIMARY KEY,
    receipt_no      VARCHAR(64) NOT NULL UNIQUE,
    branch_id       CHAR(36) NOT NULL,
    user_id         CHAR(36) NOT NULL,
    status          VARCHAR(12) NOT NULL DEFAULT 'completed',
    subtotal        DECIMAL(12,2) NOT NULL,
    discount        DECIMAL(12,2) NOT NULL DEFAULT 0,
    total           DECIMAL(12,2) NOT NULL,
    payment_method  VARCHAR(8) NOT NULL DEFAULT 'cash',
    tendered        DECIMAL(12,2) NULL,
    change_due      DECIMAL(12,2) NULL,
    note            VARCHAR(255) NULL,
    device_id       VARCHAR(64) NULL,
    created_at      DATETIME(3) NOT NULL,
    synced_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    voided_at       DATETIME(3) NULL,
    voided_by       CHAR(36) NULL,
    INDEX orders_branch_created_idx (branch_id, created_at),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (voided_by) REFERENCES users(id),
    CHECK (status IN ('completed','void')),
    CHECK (payment_method IN ('cash','card','qr'))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS order_items (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    order_id    CHAR(36) NOT NULL,
    product_id  CHAR(36) NOT NULL,
    name        VARCHAR(200) NOT NULL,
    unit        VARCHAR(8) NOT NULL,
    qty         DECIMAL(14,3) NOT NULL,
    unit_price  DECIMAL(12,2) NOT NULL,
    line_total  DECIMAL(12,2) NOT NULL,
    INDEX order_items_order_idx (order_id),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id),
    CHECK (qty > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS stock_movements (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    branch_id   CHAR(36) NOT NULL,
    product_id  CHAR(36) NOT NULL,
    delta       DECIMAL(14,3) NOT NULL,
    reason      VARCHAR(80) NOT NULL,
    order_id    CHAR(36) NULL,
    user_id     CHAR(36) NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX stock_movements_idx (branch_id, product_id, created_at),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (product_id) REFERENCES products(id),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS expense_categories (
    id    CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    name  VARCHAR(100) NOT NULL UNIQUE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // branch_id NULL = shared / head-office cost not tied to one branch.
  `CREATE TABLE IF NOT EXISTS expenses (
    id            CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    branch_id     CHAR(36) NULL,
    category_id   CHAR(36) NOT NULL,
    description   VARCHAR(255) NOT NULL,
    amount        DECIMAL(12,2) NOT NULL,
    expense_date  DATE NOT NULL,
    user_id       CHAR(36) NULL,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX expenses_date_idx (expense_date),
    INDEX expenses_branch_idx (branch_id, expense_date),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (category_id) REFERENCES expense_categories(id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    CHECK (amount > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Monthly recurring cost (rent, internet...) and its amount over time: each rate applies from its effective date.
  `CREATE TABLE IF NOT EXISTS recurring_expenses (
    id           CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    branch_id    CHAR(36) NULL,
    category_id  CHAR(36) NOT NULL,
    description  VARCHAR(255) NOT NULL,
    day_of_month TINYINT NOT NULL DEFAULT 1,
    start_date   DATE NOT NULL,
    end_date     DATE NULL,
    active       TINYINT(1) NOT NULL DEFAULT 1,
    created_by   CHAR(36) NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (category_id) REFERENCES expense_categories(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS recurring_rates (
    id             CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    recurring_id   CHAR(36) NOT NULL,
    amount         DECIMAL(12,2) NOT NULL,
    effective_from DATE NOT NULL,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY recurring_rate_uq (recurring_id, effective_from),
    FOREIGN KEY (recurring_id) REFERENCES recurring_expenses(id) ON DELETE CASCADE,
    CHECK (amount > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // One row per stock receipt. Stock is sold from the batch that expires first (never from expired batches).
  `CREATE TABLE IF NOT EXISTS stock_batches (
    id             CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    branch_id      CHAR(36) NOT NULL,
    product_id     CHAR(36) NOT NULL,
    batch_no       VARCHAR(60) NULL,
    supplier       VARCHAR(120) NULL,
    qty_received   DECIMAL(14,3) NOT NULL,
    qty_remaining  DECIMAL(14,3) NOT NULL,
    unit_cost      DECIMAL(12,2) NULL,
    received_date  DATE NOT NULL,
    expiry_date    DATE NULL,
    note           VARCHAR(255) NULL,
    created_by     CHAR(36) NULL,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX batches_product_idx (branch_id, product_id, expiry_date),
    INDEX batches_expiry_idx (branch_id, expiry_date),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (product_id) REFERENCES products(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Which batch(es) each sold line came from, so returns/voids put stock back where it belongs.
  `CREATE TABLE IF NOT EXISTS sale_allocations (
    id             CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    order_item_id  CHAR(36) NOT NULL,
    batch_id       CHAR(36) NOT NULL,
    qty            DECIMAL(14,3) NOT NULL,
    restored_qty   DECIMAL(14,3) NOT NULL DEFAULT 0,
    INDEX alloc_item_idx (order_item_id),
    FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE CASCADE,
    FOREIGN KEY (batch_id) REFERENCES stock_batches(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Timeline of what happened to an order after it was billed (items added later, returns/refunds).
  `CREATE TABLE IF NOT EXISTS order_events (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    order_id    CHAR(36) NOT NULL,
    type        VARCHAR(12) NOT NULL,
    amount      DECIMAL(12,2) NOT NULL,
    method      VARCHAR(8) NULL,
    tendered    DECIMAL(12,2) NULL,
    change_due  DECIMAL(12,2) NULL,
    reason      VARCHAR(255) NULL,
    user_id     CHAR(36) NULL,
    details     JSON NULL,
    created_at  DATETIME(3) NOT NULL,
    INDEX order_events_idx (order_id, created_at),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,


  // Cashier shifts (open -> paused for lunch -> open -> closed with a counted drawer).
  `CREATE TABLE IF NOT EXISTS shifts (
    id             CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    branch_id      CHAR(36) NOT NULL,
    user_id        CHAR(36) NOT NULL,
    user_name      VARCHAR(150) NULL,
    status         VARCHAR(8) NOT NULL DEFAULT 'open',
    opened_at      DATETIME(3) NOT NULL,
    opening_float  DECIMAL(12,2) NOT NULL DEFAULT 0,
    paused_at      DATETIME(3) NULL,
    paused_seconds INT NOT NULL DEFAULT 0,
    closed_at      DATETIME(3) NULL,
    counted_cash   DECIMAL(12,2) NULL,
    expected_cash  DECIMAL(12,2) NULL,
    variance       DECIMAL(12,2) NULL,
    summary        JSON NULL,
    note           VARCHAR(500) NULL,
    INDEX shifts_branch_idx (branch_id, opened_at),
    INDEX shifts_user_idx (user_id, status),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Timeline of a shift: open / pause / resume / close, cash in-out and drawer openings (no-sale).
  `CREATE TABLE IF NOT EXISTS shift_events (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    shift_id    CHAR(36) NULL,
    branch_id   CHAR(36) NOT NULL,
    type        VARCHAR(16) NOT NULL,
    amount      DECIMAL(12,2) NULL,
    reason      VARCHAR(255) NULL,
    user_id     CHAR(36) NULL,
    created_at  DATETIME(3) NOT NULL,
    INDEX shift_events_idx (shift_id, created_at),
    INDEX shift_events_branch_idx (branch_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Append-only activity log. No foreign keys on purpose: entries must survive whatever they describe.
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id          CHAR(36) NOT NULL PRIMARY KEY DEFAULT (UUID()),
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    user_id     CHAR(36) NULL,
    user_name   VARCHAR(150) NULL,
    branch_id   CHAR(36) NULL,
    action      VARCHAR(60) NOT NULL,
    entity      VARCHAR(40) NULL,
    entity_id   VARCHAR(64) NULL,
    summary     VARCHAR(500) NOT NULL,
    details     JSON NULL,
    ip          VARCHAR(64) NULL,
    INDEX audit_created_idx (created_at),
    INDEX audit_action_idx (action, created_at),
    INDEX audit_user_idx (user_id, created_at),
    INDEX audit_branch_idx (branch_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Idempotency log: every offline operation carries a client-generated id so
  // replaying a sync batch (flaky network) never applies it twice.
  `CREATE TABLE IF NOT EXISTS sync_ops (
    op_id       CHAR(36) NOT NULL PRIMARY KEY,
    type        VARCHAR(40) NOT NULL,
    user_id     CHAR(36) NULL,
    applied_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
]
