# ERP permission matrix

Generated from the `ROLES` table in `index.html`. Administrator has every permission (`*`).

**Where each rule is enforced**

- **In the app:** every permission below hides or blocks the button or page for that role.
- **In the database (Supabase Row Level Security):** branch isolation for every record, plus write rules per role added by `supabase_batch3.sql`. A sales login cannot write products, purchase orders, vendor bills or the chart of accounts. A warehouse login cannot write sales, vendor prices or accounting settings. Posted journals, stock movements and the audit log cannot be changed or deleted, and a trigger blocks deletes on every record type.
- Permissions that are not repeated in the database rules are enforced by the app only. A person with browser developer tools and a valid login could try to bypass them. Closing that gap needs server-side functions per action.

## Page access

| Permission | Administrator | Manager | Purchasing | Warehouse / Logistics | Sales / POS | Accounts |
|---|---|---|---|---|---|---|
| `v:acct` | Yes | Yes |  |  |  | Yes |
| `v:bi` | Yes | Yes | Yes |  | Yes | Yes |
| `v:crm` | Yes | Yes |  |  | Yes | Yes |
| `v:dash` | Yes | Yes | Yes | Yes | Yes | Yes |
| `v:dos` | Yes | Yes |  | Yes | Yes | Yes |
| `v:hr` | Yes | Yes |  |  |  |  |
| `v:mfg` | Yes | Yes | Yes | Yes |  | Yes |
| `v:ops` | Yes | Yes | Yes | Yes | Yes | Yes |
| `v:partners` | Yes | Yes | Yes |  | Yes | Yes |
| `v:po` | Yes | Yes | Yes | Yes |  | Yes |
| `v:pos` | Yes | Yes |  |  | Yes |  |
| `v:prods` | Yes | Yes | Yes | Yes | Yes | Yes |
| `v:proj` | Yes | Yes | Yes |  | Yes | Yes |
| `v:qm` | Yes | Yes | Yes | Yes |  | Yes |
| `v:quotes` | Yes | Yes |  |  | Yes |  |
| `v:ret` | Yes | Yes | Yes | Yes | Yes | Yes |
| `v:sales` | Yes | Yes |  |  | Yes | Yes |
| `v:set` | Yes | Yes |  |  |  |  |
| `v:stock` | Yes | Yes | Yes | Yes |  | Yes |
| `v:wms` | Yes | Yes | Yes | Yes |  | Yes |

## Actions

| Permission | Administrator | Manager | Purchasing | Warehouse / Logistics | Sales / POS | Accounts |
|---|---|---|---|---|---|---|
| `audit` | Yes | Yes |  |  |  | Yes |
| `bill.create` | Yes | Yes | Yes |  |  | Yes |
| `bill.override` | Yes | Yes |  |  |  | Yes |
| `company.view` | Yes | Yes |  |  |  | Yes |
| `crm.edit` | Yes | Yes |  |  | Yes |  |
| `do.create` | Yes | Yes |  |  | Yes |  |
| `do.deliver` | Yes | Yes |  | Yes |  |  |
| `do.load` | Yes | Yes |  | Yes |  |  |
| `do.pick` | Yes | Yes |  | Yes |  |  |
| `hr.manage` | Yes | Yes |  |  |  |  |
| `je.manual` | Yes | Yes |  |  |  | Yes |
| `landed.cost` | Yes | Yes | Yes |  |  | Yes |
| `loyalty.adjust` | Yes | Yes |  |  |  |  |
| `mfg.manage` | Yes | Yes |  | Yes |  |  |
| `ops.manage` | Yes | Yes |  |  |  |  |
| `partner.edit` | Yes | Yes | Yes |  | Yes |  |
| `pay` | Yes | Yes |  |  |  | Yes |
| `period.close` | Yes | Yes |  |  |  | Yes |
| `po.approve` | Yes | Yes |  |  |  |  |
| `po.create` | Yes | Yes | Yes |  |  |  |
| `po.receive` | Yes | Yes |  | Yes |  |  |
| `pos.disc` | Yes | Yes |  |  | Yes |  |
| `pos.disc.high` | Yes | Yes |  |  |  |  |
| `pos.oversell` | Yes | Yes |  |  |  |  |
| `pos.sell` | Yes | Yes |  |  | Yes |  |
| `pos.session` | Yes | Yes |  |  | Yes |  |
| `prod.edit` | Yes | Yes | Yes |  |  |  |
| `proj.manage` | Yes | Yes |  |  |  |  |
| `putaway.edit` | Yes | Yes |  | Yes |  |  |
| `qm.manage` | Yes | Yes |  | Yes |  |  |
| `return.approve` | Yes | Yes |  |  |  |  |
| `return.make` | Yes | Yes |  |  | Yes |  |
| `return.vendor` | Yes | Yes | Yes | Yes |  |  |
| `scope.all` | Yes | Yes |  |  |  | Yes |
| `stock.adjust` | Yes | Yes |  | Yes |  |  |
| `stock.move` | Yes | Yes |  | Yes |  |  |
| `sync` | Yes | Yes |  |  |  |  |
| `vendor.price` | Yes | Yes | Yes |  |  |  |
| `wms.work` | Yes | Yes |  | Yes |  |  |
| `xfer` | Yes | Yes |  | Yes |  |  |
