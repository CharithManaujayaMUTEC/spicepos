// Column additions for databases created by an earlier version: [table, column, DDL].
export const COLUMN_MIGRATIONS = [
  // Product picture: a static path (/products/001.svg) or an uploaded, resized data: URL.
  ['products', 'image', 'ALTER TABLE products ADD COLUMN image MEDIUMTEXT NULL AFTER reorder_level'],
  // Cost of the product at the moment of sale, so profit stays correct after later cost changes.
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

  // Idempotency log: every offline operation carries a client-generated id so
  // replaying a sync batch (flaky network) never applies it twice.
  `CREATE TABLE IF NOT EXISTS sync_ops (
    op_id       CHAR(36) NOT NULL PRIMARY KEY,
    type        VARCHAR(40) NOT NULL,
    user_id     CHAR(36) NULL,
    applied_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
]
