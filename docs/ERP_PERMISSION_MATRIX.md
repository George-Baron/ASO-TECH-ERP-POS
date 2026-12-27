# ERP permission matrix

Generated from the `ROLES` table in `index.html`. Administrator has every permission (`*`). There are 16 roles; each user has exactly one.

**Where each rule is enforced**

- **In the app:** every permission below hides or blocks the page or button for that role. A role with no access to a page cannot open it, even by typing its name; it is sent to its own home screen.
- **In the database (Supabase Row Level Security):** branch isolation for every record, plus a write rule per role (`supabase_batch3.sql`, `supabase_phase3.sql` and `supabase_roles.sql`). Single-job roles (Cashier, Driver, HR Officer, Production, Project User, Auditor) may write only the record types their job needs; everything else is refused by the database even from a modified browser. HR and payroll records can be read only by Administrator, Manager and HR Officer.
- Permissions that only hide a button inside a page the role can open (for example a discount limit) are enforced by the app and by the record-type limits above, not field by field.

## Roles

| Role | What it is for |
|---|---|
| Administrator | Everything, including users, settings and companies. |
| Manager | Runs a branch: all daily work, approvals and reports. |
| Purchasing | Creates purchase orders and bills; manages suppliers and product prices. |
| Warehouse / Logistics | Receives goods, moves stock, picks and delivers. |
| Sales / POS | Sells at the POS, makes quotations and delivery orders, serves customers. |
| Accounts | Books, payments, reports, period closing. |
| Cashier (POS only) | Only the Point of Sale: sell, open and close the till. No reports, no products list, no discounts, no refunds. |
| POS Supervisor | POS plus approvals: discounts, refunds, selling below stock, loyalty. Sees sales reports. |
| Inventory Manager | Stock, counts, adjustments, transfers, putaway, receiving, delivery picking. Sees product costs. |
| Purchasing Manager | Purchasing plus approving purchase orders and overriding bills. |
| Sales Manager | Sales, POS, CRM and quotations plus high discounts and refund approval, across branches. |
| Production & Quality | Manufacturing, quality checks and warehouse tasks only. |
| HR Officer | Employees, attendance, leave and payroll only. |
| Delivery Driver | Deliveries only: open deliveries and mark them delivered. |
| Project User | Projects and their tasks only. |
| Auditor (read-only) | Can open most screens and reports but cannot change anything. |

## Page access

| Page | Administrator | Manager | Purchasing | Warehouse / Logistics | Sales / POS | Accounts | Cashier (POS only) | POS Supervisor | Inventory Manager | Purchasing Manager | Sales Manager | Production & Quality | HR Officer | Delivery Driver | Project User | Auditor (read-only) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Accounting | Yes | Yes |  |  |  | Yes |  |  |  |  |  |  |  |  |  | Yes |
| Insights | Yes | Yes | Yes |  | Yes | Yes |  |  |  | Yes | Yes |  |  |  |  | Yes |
| cost | Yes | Yes | Yes |  |  | Yes |  |  | Yes | Yes |  | Yes |  |  |  | Yes |
| CRM | Yes | Yes |  |  | Yes | Yes |  |  |  |  | Yes |  |  |  |  | Yes |
| Dashboard | Yes | Yes | Yes | Yes | Yes | Yes |  |  | Yes | Yes | Yes |  |  |  |  | Yes |
| Deliveries | Yes | Yes |  | Yes | Yes | Yes |  |  | Yes |  | Yes |  |  | Yes |  | Yes |
| HR & Payroll | Yes | Yes |  |  |  |  |  |  |  |  |  |  | Yes |  |  |  |
| Manufacturing | Yes | Yes | Yes | Yes |  | Yes |  |  |  |  |  | Yes |  |  |  | Yes |
| Operations | Yes | Yes | Yes | Yes | Yes | Yes |  |  | Yes | Yes | Yes | Yes |  |  | Yes | Yes |
| Contacts | Yes | Yes | Yes |  | Yes | Yes |  |  |  | Yes | Yes |  |  |  |  | Yes |
| Purchases | Yes | Yes | Yes | Yes |  | Yes |  |  | Yes | Yes |  |  |  |  |  | Yes |
| POS | Yes | Yes |  |  | Yes |  | Yes | Yes |  |  | Yes |  |  |  |  | Yes |
| Products | Yes | Yes | Yes | Yes | Yes | Yes |  |  | Yes | Yes | Yes | Yes |  |  |  | Yes |
| Projects | Yes | Yes | Yes |  | Yes | Yes |  |  |  | Yes | Yes |  |  |  | Yes | Yes |
| Quality | Yes | Yes | Yes | Yes |  | Yes |  |  |  |  |  | Yes |  |  |  | Yes |
| Quotations | Yes | Yes |  |  | Yes |  |  |  |  |  | Yes |  |  |  |  | Yes |
| Returns | Yes | Yes | Yes | Yes | Yes | Yes |  | Yes | Yes | Yes | Yes |  |  |  |  | Yes |
| Sales | Yes | Yes |  |  | Yes | Yes |  | Yes |  |  | Yes |  |  |  |  | Yes |
| Settings | Yes | Yes |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Inventory | Yes | Yes | Yes | Yes |  | Yes |  |  | Yes | Yes |  | Yes |  |  |  | Yes |
| Warehouse tasks | Yes | Yes | Yes | Yes |  | Yes |  |  | Yes |  |  | Yes |  |  |  | Yes |

## Actions

| Action | Administrator | Manager | Purchasing | Warehouse / Logistics | Sales / POS | Accounts | Cashier (POS only) | POS Supervisor | Inventory Manager | Purchasing Manager | Sales Manager | Production & Quality | HR Officer | Delivery Driver | Project User | Auditor (read-only) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `audit` | Yes | Yes |  |  |  | Yes |  |  |  |  |  |  |  |  |  | Yes |
| `bill.create` | Yes | Yes | Yes |  |  | Yes |  |  |  | Yes |  |  |  |  |  |  |
| `bill.override` | Yes | Yes |  |  |  | Yes |  |  |  | Yes |  |  |  |  |  |  |
| `company.view` | Yes | Yes |  |  |  | Yes |  |  |  |  |  |  |  |  |  | Yes |
| `crm.edit` | Yes | Yes |  |  | Yes |  |  |  |  |  | Yes |  |  |  |  |  |
| `do.create` | Yes | Yes |  |  | Yes |  |  |  |  |  | Yes |  |  |  |  |  |
| `do.deliver` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  | Yes |  |  |
| `do.load` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
| `do.pick` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
| `hr.manage` | Yes | Yes |  |  |  |  |  |  |  |  |  |  | Yes |  |  |  |
| `je.manual` | Yes | Yes |  |  |  | Yes |  |  |  |  |  |  |  |  |  |  |
| `landed.cost` | Yes | Yes | Yes |  |  | Yes |  |  |  | Yes |  |  |  |  |  |  |
| `loyalty.adjust` | Yes | Yes |  |  |  |  |  | Yes |  |  | Yes |  |  |  |  |  |
| `mfg.manage` | Yes | Yes |  | Yes |  |  |  |  |  |  |  | Yes |  |  |  |  |
| `ops.manage` | Yes | Yes |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `partner.edit` | Yes | Yes | Yes |  | Yes |  |  |  |  | Yes | Yes |  |  |  |  |  |
| `pay` | Yes | Yes |  |  |  | Yes |  |  |  |  |  |  |  |  |  |  |
| `period.close` | Yes | Yes |  |  |  | Yes |  |  |  |  |  |  |  |  |  |  |
| `po.approve` | Yes | Yes |  |  |  |  |  |  |  | Yes |  |  |  |  |  |  |
| `po.create` | Yes | Yes | Yes |  |  |  |  |  |  | Yes |  |  |  |  |  |  |
| `po.receive` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
| `pos.disc` | Yes | Yes |  |  | Yes |  |  | Yes |  |  | Yes |  |  |  |  |  |
| `pos.disc.high` | Yes | Yes |  |  |  |  |  |  |  |  | Yes |  |  |  |  |  |
| `pos.oversell` | Yes | Yes |  |  |  |  |  | Yes |  |  |  |  |  |  |  |  |
| `pos.sell` | Yes | Yes |  |  | Yes |  | Yes | Yes |  |  | Yes |  |  |  |  |  |
| `pos.session` | Yes | Yes |  |  | Yes |  | Yes | Yes |  |  | Yes |  |  |  |  |  |
| `prod.edit` | Yes | Yes | Yes |  |  |  |  |  | Yes | Yes |  |  |  |  |  |  |
| `proj.manage` | Yes | Yes |  |  |  |  |  |  |  |  |  |  |  |  | Yes |  |
| `putaway.edit` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
| `qm.manage` | Yes | Yes |  | Yes |  |  |  |  |  |  |  | Yes |  |  |  |  |
| `return.approve` | Yes | Yes |  |  |  |  |  | Yes |  |  | Yes |  |  |  |  |  |
| `return.make` | Yes | Yes |  |  | Yes |  |  | Yes |  |  | Yes |  |  |  |  |  |
| `return.vendor` | Yes | Yes | Yes | Yes |  |  |  |  | Yes | Yes |  |  |  |  |  |  |
| `scope.all` | Yes | Yes |  |  |  | Yes |  |  |  |  | Yes |  |  |  |  | Yes |
| `stock.adjust` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
| `stock.move` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
| `sync` | Yes | Yes |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `vendor.price` | Yes | Yes | Yes |  |  |  |  |  |  | Yes |  |  |  |  |  |  |
| `wms.work` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  | Yes |  |  |  |  |
| `xfer` | Yes | Yes |  | Yes |  |  |  |  | Yes |  |  |  |  |  |  |  |
