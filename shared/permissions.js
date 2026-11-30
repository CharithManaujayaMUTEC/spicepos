// Permission catalog shared by the API (enforcement) and the web app (UI gating).
// Roles are stored in the database and reference these keys.
export const PERMISSION_GROUPS = [
  {
    group: 'Point of Sale',
    items: [
      ['pos.sell', 'Use the POS and create orders'],
      ['pos.discount', 'Apply discounts at checkout'],
    ],
  },
  {
    group: 'Order management',
    items: [
      ['orders.view', 'View orders of own branch'],
      ['orders.view_all', 'View orders of all branches'],
      ['orders.void', 'Void completed orders'],
      ['orders.amend', 'Add items to an order after it was billed'],
      ['orders.return', 'Return items / refund an order'],
    ],
  },
  {
    group: 'Products & inventory',
    items: [
      ['products.view', 'View products'],
      ['products.manage', 'Create / edit / import products and categories'],
      ['inventory.view', 'View stock levels'],
      ['inventory.adjust', 'Adjust stock'],
    ],
  },
  {
    group: 'Shifts & sales',
    items: [
      ['shifts.operate', 'Open, pause and close own shift, cash in/out, open the cash drawer'],
      ['shifts.view', 'View shifts and end-of-shift reports of all cashiers'],
      ['shifts.manage', 'Close a shift on behalf of a cashier'],
      ['sales.view', 'View the Sales analytics (daily, monthly, shift-wise)'],
    ],
  },
  {
    group: 'Finance & costs',
    items: [
      ['finance.view', 'View finance analytics and expenses'],
      ['finance.manage', 'Record, edit and delete expenses'],
    ],
  },
  {
    group: 'User management',
    items: [
      ['users.view', 'View users'],
      ['users.manage', 'Create / edit / deactivate users'],
    ],
  },
  {
    group: 'Access management',
    items: [['roles.manage', 'Create roles and edit their permissions']],
  },
  {
    group: 'Activity log',
    items: [['logs.view', 'View the activity log (who did what, when)']],
  },
  {
    group: 'Administration',
    items: [
      ['branches.manage', 'Manage branches'],
      ['reports.view', 'View dashboard and reports'],
    ],
  },
]

export const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i[0]))
