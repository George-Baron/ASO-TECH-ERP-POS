# Server API contract: `/erp/v1` (shared foundation, slice 1)

Base address: `server` (or `wms`) in `config.js`, the same Render server. Browser client: `js/00-api.js` (`API.get`, `API.post`, `API.me`, `API.nextNumber`, `API.audit`).

Common rules
- Header `Authorization: Bearer <Supabase access token>`. The server verifies it with Supabase; user, role, company and branch come from the `profiles` table.
- Header `X-Request-Id` (8 to 64 letters, digits, `_`, `-`): optional; returned on every response and written to the audit log. Errors are `{ "error", "code", "request_id" }`.
- Header `Idempotency-Key` on changes: same key and same body returns the first answer (`replayed: true`); same key with a different body is 409.
- Rate limit: 240 requests a minute per user per server instance (setting `ERP_RATE_PER_MINUTE`), 429 with `Retry-After`.
- The client retries GET only (3 tries), has a 20 s timeout, refreshes the session once on 401, and reports `SESSION_EXPIRED`, `TIMEOUT`, `NETWORK`.

| Endpoint | Method | Who | Request | Response | Errors | Audit |
|---|---|---|---|---|---|---|
| `/health` | GET | anyone | none | `{ok, api, time}` | | no |
| `/me` | GET | any active user | none | user (id, name, role, branch, company), company, server time | 401, 403 | no |
| `/audit` | GET | admin, manager, auditor | filters: module, entity, record, action, user, from, to, limit (max 200), offset | rows, limit, offset; own company only, own branch for branch users | 403 | no |
| `/numbering/next` | POST | admin, manager, purchasing, warehouse, sales, accounts | `{key (2 to 20 capitals), prefix?, perBranch?, branch?, period?, width?}` | `{number}` such as `INV-00001` or `GRN-2026-12-00001` | 400, 403, 409, 422 | yes (`foundation/numbering/next`) |

### Approvals and notifications (`/erp/v1/approvals`, `/erp/v1/notifications`)
Policies say when approval is needed (module, entity, amount range, optional branch) and who approves (levels in order; steps in the same level run side by side; each step has a role, a count and an optional approval limit; the first level whose limit covers the amount ends the chain). No matching policy means `{required:false, status:"not_required"}`.

| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/approvals/policies` | GET | admin, manager, auditor | policies with steps |
| `/approvals/policies` | POST | admin | `{name, module, entity, min_amount?, max_amount?, branch_id?, separation?, expire_hours?, escalate_hours?, steps:[{level, role, required?, limit?}]}` |
| `/approvals/policies/:id/active` | POST | admin | `{active}` |
| `/approvals` | POST | any signed-in user (own branch) | submit `{module, entity, record, amount, branch?, payload?, reason?}`. Module services will call the engine directly with a server-computed amount. 409 `ERP_APPROVAL_OPEN` if the record already has a pending request |
| `/approvals?mine=pending` / `?requested=1` / `?status=` | GET | any | inbox: only requests this user can act on now |
| `/approvals/:id` | GET | same company and branch (or requester) | request, history, steps, `can_decide` |
| `/approvals/:id/decide` | POST | an approver for the current level | `{decision:"approve"\|"reject", comment}`; reject needs a comment; 403 `ERP_APPROVAL_SEPARATION` for own request; 409 if not pending |
| `/approvals/:id/cancel` | POST | requester or admin | |
| `/approvals/:id/resubmit` | POST | requester or admin | only rejected, expired or cancelled; new request, version + 1 |
| `/approvals/check?module&entity&record` | GET | any | `{found, approved, status}` for modules to gate on |
| `/approvals/delegations` | GET, POST | any (admin may set for others) | `{to_user, valid_from?, valid_to}` |
| `/approvals/delegations/:id/end` | POST | owner or admin | |
| `/notifications`, `/notifications/count`, `/notifications/read` | GET, GET, POST | own only | `read` takes `{ids}` or `{all:true}` |

Background: `/jobs/approvals` (also in `/jobs/tick`, every 15 minutes) expires and escalates requests. An escalated request can be decided by an administrator.

### Sign-in security (`/erp/v1/auth`)
| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/auth/failed` | POST | no sign-in, 20 a minute per address | `{username}`; always `{ok:true}`; 5 failures in 15 min lock the account 15 min |
| `/auth/success` | POST | signed-in user | records a sign-in |
| `/auth/history` | GET | own; `?all=1` admin | |
| `/auth/locks` | GET | admin | |
| `/auth/lock`, `/auth/unlock` | POST | admin | `{user_id, minutes?, reason?}`; audited. A locked user gets 423 `ERP_LOCKED` on every call |

### Documents (`/erp/v1/documents`)
| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/documents` | POST | any signed-in user (HR and payroll: admin) | `{module, entity, record, filename, data_base64, branch?}`; types pdf, png, jpg, webp, csv, txt, xlsx, docx; max 5 MB; content checked against type |
| `/documents?module&entity&record` | GET | same company and branch | list |
| `/documents/:id/download` | GET | same company and branch | attachment, `nosniff`; HR and payroll downloads audited |
| `/documents/:id` | DELETE | uploader or admin | hidden, row kept, audited |
Locked users (423) are refused by every server API, not only `/erp/v1`.

### Inventory (`/erp/v1/inventory`)
| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/available?product&branch` | GET | signed in (own branch; head office names a branch) | on_hand, sellable, quarantined, damaged, expired, held_for_delivery_orders, reserved, available |
| `/reservations` | POST | admin, manager, warehouse, sales, purchasing, accounts | `{product, qty, source_module, source_entity, source_ref, branch?, idempotency_key?, expires_minutes?}`; 409 `INV_INSUFFICIENT`; repeat with the same key returns the same reservation (200) |
| `/reservations?product&status&source_ref` | GET | same | |
| `/reservations/:id/release`, `/consume` | POST | same | consume `{qty?}`; the stock itself moves through the delivery process |
| `/adjustments` | POST | roles with stock.adjust | `{product, loc, lot?, qty (signed), reason, unit_cost?, branch?}`; posts at once, or returns `approval.required` and waits for approval (policy module `inventory`, entity `adjustment`) |
| `/adjustments/:id/apply` | POST | stock.adjust | only after the approval request is approved; 409 `INV_NOT_APPROVED` |
| `/adjustments` | GET | | list with approval status |
| `/valuation?branch&method=avg\|fifo` | GET | admin, manager, accounts, warehouse, purchasing | |
| `/moves?product&loc&type&ref&from&to&limit&offset` | GET | | ledger history |
| `/reconcile?branch` | GET | | ledger vs stock view |

### Products (`/erp/v1/products`) and more inventory
| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/products` | POST | admin, manager, purchasing | `{sku, name, barcode?, barcodes?:[{code,n}], category, uom, cost, price, tax, reorder, track, mk, packs:[{n, mk, price, name, barcode}]}`; price from markup is computed on the server; 409 `ERP_DUPLICATE_SKU` / `ERP_DUPLICATE_BARCODE`; warns on wrong check digit |
| `/products/:id` | POST or PUT | same | partial update, `expected_u` for conflict check (409 `ERP_CONFLICT`), `reason`; writes price history |
| `/products/:id` | DELETE | admin, manager | soft delete; 409 `ERP_HAS_STOCK` / `ERP_HAS_RESERVATION` |
| `/products?q&category&limit&offset`, `/products/:id`, `/products/lookup?code`, `/products/categories` | GET | any product-viewing role | lookup returns pack units |
| `/products/:id/price-history` | GET | not sales | |
| `/inventory/lots` | POST, GET | warehouse roles / any | `?product&status=expired\|expiring\|ok&expiring_days` |
| `/inventory/fefo?product&qty` | GET | any | lots to take, earliest expiry first, expired excluded |
| `/inventory/convert?product&qty&from&to` | GET | any | units: `piece`, `12`, `pack:12` or the pack name |
| `/inventory/reorder?branch` | GET | any | products at or below their reorder level |
| `/inventory/quality?branch` | GET | admin, manager, accounts, warehouse | data quality checks |

### Procurement (`/erp/v1/procurement`)
| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/pos` | POST, GET | admin, manager, purchasing (view also warehouse, accounts) | create `{branch, vendorId, lines:[{p,q,c?,d?}], note}`; blank cost uses the best vendor price, then product cost; total computed on the server |
| `/pos/:id` | GET, POST/PUT | same | update only drafts, `expected_u` for conflicts (409) |
| `/pos/:id/submit` | POST | same | confirms, or sends for approval when a policy (module procurement, entity po) applies |
| `/pos/:id/settle` | POST | same | awaiting becomes confirmed once approved, or draft if rejected |
| `/pos/:id/cancel`, `/pos/:id/close` | POST | same | cancel refused after receipts (409 `PRO_HAS_RECEIPTS`); close short only for partly received, reason required |
| `/bills` | POST, GET | admin, manager, purchasing, accounts | 3-way match; 409 `PRO_PRICE_VARIANCE` / `PRO_DUP_INVOICE`; 422 `PRO_OVER_BILL`; 409 `ACC_PERIOD_CLOSED`; posts the journal |
| `/returns` | POST, GET | admin, manager, purchasing, accounts | `{poId, loc, reason, method: credit\|1000\|1010, lines:[{i,k,lot?}]}`; 422 `PRO_OVER_RETURN`, 422 `PRO_BAD_LOCATION`; stock short at the location is refused (WMS error) |
| `/prices`, `/prices/best?product&qty` | GET, POST | edit: admin, manager, purchasing | vendor price list |
| `/requests`, `/requests/:id/decide`, `/requests/:id/orders` | GET, POST | decide: admin, manager | approved requests become orders grouped by vendor |

### Accounting (`/erp/v1/accounting`)
| Endpoint | Method | Who | Notes |
|---|---|---|---|
| `/accounts` | GET, POST | view/save: admin, accounts, manager | POST creates or updates `{id,name,type,active}`; type locked once posted (409 `ACC_TYPE_LOCKED`) |
| `/journals` | POST, GET | admin, accounts, manager | `{branch,date,memo,ref,lines:[{acc,dr,cr}]}`; 422 `ACC_UNBALANCED` / `ACC_NO_ACCOUNT` / `ACC_INACTIVE`; 409 `ACC_PERIOD_CLOSED`; GET filters `from,to,acc,q,branch` |
| `/journals/:id/reverse` | POST | same | `{reason,date?}`; 409 `ACC_ALREADY_REVERSED` / `ACC_IS_REVERSAL` |
| `/periods`, `/periods/generate`, `/periods/:id` | GET, POST | close/reopen: admin, accounts (reopen: admin only, reason) | 409 `ACC_PERIOD_NOT_ENDED` / `ACC_EARLIER_OPEN` |
| `/payments` | POST | admin, accounts, manager | `{kind:bill\|inv, doc, amt, acc, date?, ref?}`; 422 `ACC_OVERPAY`, `ACC_BAD_PAY_ACCOUNT` |
| `/trial-balance?from&to&branch`, `/ledger/:acc?from&to` | GET | admin, accounts, manager | straight from the journals |
| `/reports/pl?from&to`, `/reports/bs?asof` | GET | admin, accounts, manager | profit and loss, balance sheet |
| `/year-end` | POST | admin, accounts | `{fy, branch}`; 409 `ACC_YEAR_NOT_ENDED` / `ACC_YE_DONE` / `ACC_NOTHING_TO_CLOSE` |
| `/budgets?fy`, `/budgets` | GET, POST | save: admin, accounts | `{fy, rows:[{acc, m:[12]}]}` income and expense accounts only |
| `/assets`, `/assets/:id/schedule`, `/assets/:id/dispose`, `/depreciation` | GET, POST | write: admin, accounts | depreciation `{branch, through:'YYYY-MM'}` posts all due months in one transaction |
| `/bank?acc`, `/bank/statement`, `/bank/match`, `/bank/reconcile`, `/bank/reconcile/:id/undo` | GET, POST | write: admin, accounts | finish refused unless the difference is zero (409 `ACC_REC_DIFF`) |

Existing APIs, unchanged: `/wms/v1`, `/mfg/v1`, `/report/v1`, `/api`, `/jobs/*`.

## Sales (`/erp/v1/sales`)
| Path | Method | Roles | Notes |
|---|---|---|---|
| `/quotes`, `/quotes/:id` | GET, POST, PUT | write: admin, manager, sales | server prices; sales role max 10% discount; price change manager only with `priceReason` |
| `/quotes/:id/send`, `/settle`, `/decide`, `/convert` | POST | admin, manager, sales | 409 `SAL_QUOTE_STATE`, `SAL_QUOTE_EXPIRED` |
| `/orders`, `/orders/:id`, `/orders/:id/cancel` | GET, POST | admin, manager, sales | draft only; 409 `SAL_DO_PICKED` when stock is reserved |
| `/orders/:id/deliver` | POST | admin, manager, sales | loaded orders only; 409 `SAL_CREDIT_LIMIT`, `SAL_PICK_MISMATCH`, `SAL_DO_STATE` |
| `/invoices?customer&open`, `/statement/:customer` | GET | admin, manager, sales, accounts, warehouse | due and status from payments |
| `/rules`, `/price?product&qty&customer` | GET, POST | rules write: admin, manager | |
| `/report?from&to&branch` | GET | admin, manager, accounts, sales | |
| `/returns`, `/returns/returnable/:invoice` | GET, POST | write: admin, manager, sales | 409 `SAL_OVER_RETURN`, `SAL_OVER_CREDIT`, `SAL_NO_REFUND`, `SAL_RMA`, `SAL_NO_LOCATION` |
| `/vouchers`, `/vouchers/coupon`, `/vouchers/gift`, `/vouchers/check`, `/vouchers/:id/switch` | GET, POST | coupon and switch: admin, manager; gift sale: admin, manager, sales | |
| `/recurring`, `/recurring/run` | GET, POST | write: admin, manager | one invoice per template per run |
| `/web`, `/web/:id/confirm`, `/web/:id/cancel` | GET, POST | admin, manager, sales | 409 `SAL_NO_WEB` when the store tables are not installed |

## POS gateway (`/erp/v1/pos`)
| Path | Method | Roles | Body / query | Result | Errors |
|---|---|---|---|---|---|
| `/pos/catalogue?branch=` | GET | admin, manager, sales, accounts | | `{taxRate, rules, products[{id,sku,barcode,name,price,tax,packs,onShop}]}` (no cost) | 403 |
| `/pos/sales` | POST | admin, manager, sales | `{branch, sales[<=100]}` | `{accepted, duplicate, rejected, results[{id,status,no,invoiceNo?,exceptions[],code?,error?}]}` | 403, 422 |
| `/pos/exceptions?status=open` | GET | admin, manager, sales, accounts | | `{rows}` | 403 |
| `/pos/exceptions/:id/resolve` | POST | admin, manager | `{note}` | `{exception}` | 403, 404, 409, 422 |
| `/pos/returns` | POST | admin, manager, sales | `{branch, returns[<=100]}` each `{id,no,srcId,lines[{i,q}],method(1000/1010/2300),restock,reason,date,apprBy?,giftCode?}` | `{accepted,duplicate,rejected,results[{id,status,no,total,giftCode,points,exceptions[],code?,error?}]}` | 403, 409 POS_SALE_MISSING / POS_OVER_RETURN |
| `/pos/summary?branch=&date=` | GET | admin, manager, sales, accounts | | counts, total, tax, byMethod, openExceptions | 403 |
Per-sale refusal codes: `POS_NO_PRODUCT, POS_BAD_QTY, POS_BAD_PRICE, POS_UNBALANCED, POS_UNDERPAID, POS_BAD_PAY, POS_BRANCH, POS_DUP_NO, POS_NO_SHOP, POS_CREDIT_CUSTOMER, POS_NO_CUSTOMER, ACC_PERIOD_CLOSED, ACC_NO_ACCOUNT`.

## CRM (`/erp/v1/crm`)
| Path | Method | Roles | Body | Result | Errors |
|---|---|---|---|---|---|
| `/crm/leads` | GET | admin, manager, sales, accounts | `?stage=&mine=1&branch=` | `{rows}` | 403 |
| `/crm/leads` | POST | admin, manager, sales | `{branch?, name, company?, phone?, email?, source?, value?, next?, allowDuplicate?}` | `{lead}` 201 | 403, 409 `CRM_DUPLICATE`, 422 |
| `/crm/leads/:id` | GET / POST | view / owner or manager | update `{name?, company?, phone?, email?, source?, value?, next?}` | `{lead}` | 403, 404, 409 `CRM_CLOSED`, 422 |
| `/crm/leads/:id/contact` | POST | owner or manager | `{kind: call/email/visit/whatsapp/note, text, next?}` | `{lead}` | 409, 422 |
| `/crm/leads/:id/stage` | POST | owner or manager | `{stage, reason? (lost), confirmZero? (won)}` | `{lead, customer?}` | 409 `CRM_CLOSED`/`CRM_ZERO_VALUE`/`CRM_SAME`, 422 |
| `/crm/leads/:id/assign` | POST | admin, manager | `{owner}` | `{lead}` | 403, 422 |
| `/crm/pipeline` | GET | view | | stages, openValue, forecast, overdue, winRate | 403 |
| `/crm/customers` | GET | view | | `{rows[{id,name,orders,total,last,contacts}]}` | 403 |
| `/crm/customers/:id/contacts` | GET / POST | view / sales+ | `{kind, text, next?, branch?}` | contact history / `{contact}` | 404, 422 |
| `/crm/tasks?status=&lead=&partner=&overdue=1&mine=1` | GET | | `{today, overdue, rows[{..., overdue}]}`; sales staff see only their own | 403 |
| `/crm/tasks` | POST | `{lead or partner, title, due, owner?, note?}` | `{task}` 201; only a manager can give a task to someone else | 403, 404, 422 |
| `/crm/tasks/:id/done\|cancel\|reopen\|move` | POST | `{result?}` / `{due}` | `{task}`; owner or manager only | 403, 409 `CRM_TASK_STATE`, 422 |
| `/crm/leads/import` | POST | `{rows[{name,company,phone,email,source,value,next}], branch?, commit?}` | checks first; any error means nothing is saved; duplicates of open leads are skipped; `commit:true` saves | 403, 422 |
| `/crm/leads/export`, `/crm/customers/export` | GET | | `{filename, csv}` | 403 |

## HR and payroll (`/erp/v1/hr`) - administrators and managers only
| Path | Method | Body | Result | Errors |
|---|---|---|---|---|
| `/hr/employees` | GET / POST | `{name, title?, salary, start, end?, phone?, email?, branchId}` | rows / `{employee}` 201 | 403, 422 `HR_NAME/HR_BAD_SALARY/HR_BAD_DATE` |
| `/hr/employees/:id` | POST / PUT | any of the above | `{employee}` (salary history appended) | 403, 404, 422 |
| `/hr/attendance?date=&branch=` | GET | | `{date, rows[{emp,name,status}]}` | 403 |
| `/hr/attendance` | POST | `{emp, date, status: present/late/absent/leave/off or '' to clear}` | `{attendance}` | 409 `HR_PAY_LOCKED`, 422 `HR_FUTURE/HR_NOT_EMPLOYED/HR_BAD_STATUS` |
| `/hr/leaves` | GET / POST | `{emp, type, from, to, reason?}` | rows / `{leave}` | 409 `HR_LEAVE_OVERLAP/HR_PAY_LOCKED`, 422 |
| `/hr/leaves/:id/decide` | POST | `{decision: approve/reject}` | `{leave}` | 409 `HR_LEAVE_DONE/HR_LEAVE_OVERLAP` |
| `/hr/payroll` | GET / POST | `{branch?, month: YYYY-MM}` | rows / `{payroll}` (server-calculated) | 409 `HR_PAY_EXISTS`, 422 `HR_FUTURE/HR_NO_STAFF/HR_BAD_MONTH` |
| `/hr/leaves/balances?year=&branch=` | GET | | `{year, limits, rows[{emp,name,annual{entitlement,carried,used,pending,left},sick{...},unpaid,other}]}`; limits from settings `leaveAnnual`, `leaveSick`, `leaveCarry` (0 = no limit); first-year entitlement prorated by months | 403 |
| `/hr/leaves/:id/decide` (approve) | POST | `{decision:"approve", override?:true}` | refused when annual or sick days would go below zero; only an administrator may send `override:true` (audited as `override`) | 409 `HR_NO_BALANCE` |
| `/hr/payroll/:id/payslip?emp=` | GET | | `{html}` print page (posted or paid payroll only) | 404, 409 `HR_BAD_STATE` |
| `/hr/payroll/:id/payslips/email` | POST | `{emp?}` | `{queued, sent[], skipped[]}`; employees without an email address are skipped; goes through the outbox | 409 `HR_BAD_STATE` |
| `/hr/jobs` | GET / POST | POST `{id?, title, dept?, open, status open/closed, descr?, branch}` | rows with applicant and hired counts / `{job}` | 403, 422 |
| `/hr/applicants?job=&status=` | GET / POST | POST `{job, name, phone or email, source?, note?}` | rows / `{applicant}` 201 | 409 `HR_APPLIED/HR_JOB_CLOSED`, 422 |
| `/hr/applicants/:id/stage` | POST | `{stage: screening/interview/offer/rejected, note?}` | `{applicant}` with history | 409 `HR_APPLICANT_DONE`, 422 |
| `/hr/applicants/:id/hire` | POST | `{salary, start, title?}` | creates the employee through the normal HR service, marks the applicant hired, closes the job when filled; `{applicant, employee}` | 409 `HR_APPLICANT_DONE`, 422 |
| `/hr/payroll/:id` | GET | | `{payroll}` | 403, 404 |
| `/hr/payroll/:id/verify` | POST | | `{payroll}` | 403 `HR_SAME_PERSON`, 409 `HR_BAD_STATE` |
| `/hr/payroll/:id/post` | POST | | posts journal 6020 / 2320 / 2310 | 409, 422 `ACC_PERIOD_CLOSED` |
| `/hr/payroll/:id/pay` | POST | `{account: 1010 or 1000}` | clears 2320 | 409, 422 `HR_BAD_ACCOUNT` |
| `/hr/payroll/:id/cancel` | POST | `{reason?}` | draft or verified only | 409 |
| `/hr/summary` | GET | | headcount, salary bill, pending leave, open payroll | 403 |

## Projects (`/erp/v1/projects`)
| Path | Method | Roles | Notes |
|---|---|---|---|
| `/projects`, `/projects/:id` | GET | admin, manager, sales, purchasing, accounts | list with health and budget use; detail with tasks, time, costs |
| `/projects` | POST | admin, manager | `{branch, name, custId?, owner?, start, due, budget, rate, notes}` 201 |
| `/projects/:id` | POST/PUT | admin, manager | update; refused when done or cancelled (409 `PRJ_CLOSED`) |
| `/projects/:id/status` | POST | admin, manager | `{status}`; 409 `PRJ_BAD_STATUS`, `PRJ_OPEN_TASKS` |
| `/projects/:id/tasks` | POST | admin, manager | `{title, owner?, start, due, priority}` |
| `/projects/tasks?project=&mine=1&open=1` | GET | view | |
| `/projects/tasks/:id/status` | POST | owner or manager | `{status: open/doing/done/cancelled, note?}` |
| `/projects/:id/time` | POST | view roles | `{date, hours, note, rate?}`; 409 `PRJ_DAY_FULL`; response has `overBudget` |
| `/projects/:id/costs` | POST | admin, manager | `{date, amount, desc}`; response has `overBudget` |
| `/projects/:id/gantt` | GET | | `{from, to, days, todayOffset, rows[{title, owner, start, due, offset, span, status, late}]}` | 403, 404 |

## Helpdesk (`/erp/v1/helpdesk`)
| Path | Method | Roles | Notes |
|---|---|---|---|
| `/helpdesk/tickets?filter=open|mine|late|solved` | GET | admin, manager, sales, accounts | rows include customer, assignedTo, late, leftHours |
| `/helpdesk/tickets` | POST | admin, manager, sales | `{branch, title, descr?, custId?, ref?, priority, asg?}` 201 |
| `/helpdesk/tickets/:id/status` | POST | edit roles | `{status, note?}`; solving needs a note (422 `TKT_NEED_NOTE`); closing is manager-only; 409 `TKT_BAD_MOVE`, `TKT_CLOSED` |
| `/helpdesk/tickets/:id/{assign,priority,note}` | POST | edit roles | priority recalculates the deadline |
| `/helpdesk/report`, `/helpdesk/sla` | GET | view | `/helpdesk/sla` POST (manager) sets hours for low, normal, high, urgent |
| `/helpdesk/tickets/:id/email` | POST | `{message, to?}` | queues an email to the customer, adds a note to the ticket; `{queued, to, ticket}` | 403, 404, 409 `TKT_CLOSED`, 422 `TKT_TEXT/DOC_NO_EMAIL` |

## Logistics (`/erp/v1/logistics`)
| Path | Method | Roles | Notes |
|---|---|---|---|
| `/logistics/vehicles` | GET / POST / POST :id | view / admin, manager | plate unique (409 `LOG_PLATE_DUP`); a vehicle on a live trip cannot leave service (409 `LOG_VEHICLE_BUSY`) |
| `/logistics/trips`, `/logistics/trips/ready`, `/logistics/trips/:id` | GET | view (drivers see their own) | ready = picked or loaded orders not on a live trip |
| `/logistics/trips` | POST | admin, manager, warehouse | `{branch, date, vehicleId, driverId, orders[], allowOver?}`; 409 `LOG_DOUBLE_BOOKED`, `LOG_DO_TAKEN`, `LOG_DO_STATE`, `LOG_OVER_CAPACITY` |
| `/logistics/trips/:id/dispatch` | POST | plan roles | `{odometer}`; 409 `LOG_DO_NOT_LOADED`; 422 `LOG_ODO_BACK` |
| `/logistics/trips/:id/stop` | POST | delivered: admin, manager, sales; failed: plan roles | `{seq, result: delivered/failed, reason?, receivedBy?}`; delivered posts through Sales |
| `/logistics/trips/:id/complete`, `/cancel` | POST | plan roles | 409 `LOG_OPEN_STOPS`; cancel only before dispatch |
| `/logistics/fuel` | GET / POST | view / plan roles | odometer cannot go backwards |
| `/logistics/report` | GET | non-driver view roles | trips, success rate, km, fuel, cost per km, litres per 100 km |
| `/staff?roles=a,b` | GET | admin, manager, sales, accounts, warehouse, purchasing | active staff with real ids for pickers |
| `/logistics/trips/:id/sequence` | POST | `{order:[doId,...]}` every stop once | planned trips only; `{trip}` with new `seq` | 409 `LOG_TRIP_STATE`, 422 `LOG_BAD_ORDER` |
| `/logistics/trips/:id/stop` (extra fields) | POST | `lat`, `lng` (phone location), `proofDoc` (id of a photo uploaded through `/documents` with module `logistics`, entity `stop`, record `<tripId>:<seq>`) | saved on the stop as `gps` and `proofDoc` | 422 `LOG_BAD_GPS/LOG_NO_PROOF` |

## Reports (`/erp/v1/insights`, GET only)
| Path | Roles | Notes |
|---|---|---|
| `/insights/kpis` | admin, manager, accounts | sales today and month, income, expenses, profit, receivables, payables, cash, inventory value, overdue tickets, open leads |
| `/insights/receivables`, `/payables?asof=&branch=` | admin, manager, accounts | ageing buckets current, 31-60, 61-90, 90+ per party |
| `/insights/cash?asof=&branch=` | admin, manager, accounts | accounts 1000, 1010 and bank-flagged accounts |
| `/insights/sales/product|customer|branch?from=&to=&limit=` | admin, manager, accounts, sales | revenue before tax, cost, margin; 422 on bad dates |
| `/insights/catalogue` | GET | | the list of reports, periods and schedules | 403 |
| `/insights/run?report=&period=month\|last30\|ytd&from=&to=&asof=&branch=` | GET | | `{title, columns, rows, total, chart{labels,values}}` for receivables, payables, cash, sales-product, sales-customer, sales-branch, kpis | 403, 422 `RP_UNKNOWN` |
| `/insights/export?report=...` | GET | same | `{filename, csv}` | 403 |
| `/insights/saved` | GET / POST | POST `{name, report, period, every daily/weekly/monthly?, to_email?}` | your saved reports (administrator sees all); a report you may not see is refused when saving | 403, 422 |
| `/insights/saved/:id/run`, `/insights/saved/:id/delete`, `/insights/saved/run-due` | GET / POST / POST | | runs with the permissions of the person who saved it; run-due is administrator only and is also run by the server every 15 minutes | 403, 404 |
Users tied to one branch always get their own branch only.

## Administration (`/erp/v1/admin`, administrator only unless noted)
| Path | Method | Notes |
|---|---|---|
| `/admin/users` | GET / POST | list with last sign-in, lock, switched-off modules / create (needs service key on the server; 501 `ADM_NO_SERVICE_KEY` otherwise) |
| `/admin/users/:id` | POST | name, role, branch, active, email, phone; 409 `ADM_SELF`, `ADM_LAST_ADMIN` |
| `/admin/users/:id/password` | POST | new password, at least 10 characters |
| `/admin/access` | GET / POST | `{user_id, module, allowed, reason}`; modules pos po stock wms mfg sales crm hr proj desk log rpt acct |
| `/admin/branches`, `/admin/branches/:id` | GET (any role) / POST | code locked after creation |
| `/admin/numbering` | GET / POST | counters only move forward (409 `ADM_SEQ_BACK`) |
| `/admin/settings` | GET (any role) / POST | named settings only; 422 `ADM_BAD_SETTING` |
| `/admin/cutover` | POST | `{module, active}`; `GET /cutover` is open to every signed-in user |
| `/admin/outbox`, `/outbox/test`, `/outbox/flush` | GET / POST | email and text queue |
`GET /me` now also returns `user.denied` (modules switched off for you).

## AI governance (`/erp/v1/ai`)
| Path | Method | Roles | Notes |
|---|---|---|---|
| `/ai/agents` | GET | admin, manager, auditor | config, usage today, last run, list of things agents can never do |
| `/ai/agents/:name` | POST | admin | `{enabled, level 0-4, dailyCap 1-50, reason}` |
| `/ai/agents/:name/run` | POST | admin | runs once; result `{status, created, requests, rejected}` |
| `/ai/runs` | GET | admin, manager, auditor | recent runs without the facts |
| `/ai/suggestions`, `/ai/suggestions/:id/decide` | GET / POST | read: admin, manager, auditor; decide: admin, manager | `{decision: accept|dismiss, note}`; 409 when already decided |
| `/ai/chat` | POST | `{question}` | `{answer, sections, readOnly:true, left}`; the model gets only the figures the asker may see, no tools; 30 questions a day each | 429 `AI_LIMIT`, 503 `AI_UNAVAILABLE` |
| `/ai/rules` | GET / POST | POST `{name, type overdue_invoices/overdue_bills/late_tickets/stale_leads, threshold, priority, assignee?}` | rules (administrator creates, administrator or manager reads) | 403, 422 |
| `/ai/rules/:id/toggle\|delete`, `/ai/rules/run`, `/ai/rules/:id/run` | POST | | administrator only; a rule creates one open task per match and nothing else | 403, 404 |

## Accounting extras (`/erp/v1/accounting`)
| Path | Method | Roles | Body / query | Notes |
|---|---|---|---|---|
| `/currencies` | GET, POST | view: admin, accounts, manager; set: admin, accounts | `{code, name?, rate, date?}` | rate = your money per one unit; history in `/currencies/rates?code=` |
| `/fx-journals` | POST | admin, accounts, manager | `{branch, currency, date, memo, ref, lines[{acc,dr,cr,an?}]}` in the foreign currency | 422 ACC_NO_CURRENCY, ACC_NO_RATE, ACC_UNBALANCED |
| `/analytics` | GET, POST | set: admin, accounts | `{code, name, active?}` | `/analytics/report?from&to&branch` gives income, cost, result |
| `/reports/tax` | GET | admin, accounts, manager | `from, to, branch` | output tax, input tax, VAT payable, withheld |
| `/tax-returns` | GET, POST | file: admin, accounts | `{branch, from, to, settle?, payAccount?, note?}` | 409 ACC_TAX_FILED, ACC_TAX_OVERLAP |
| `/journals/import` | POST | admin, accounts | `{branch, source, rows[{group,date,ref,memo,acc,dr,cr,an?}], commit?}` | dry run unless `commit: true`; all-or-nothing; repeat skips |

## Document email and print
| Path | Method | Roles | Body | Notes |
|---|---|---|---|---|
| `/sales/quotes/:id/email` | POST | admin, manager, sales | `{to?}` (defaults to the customer email) | 409 DOC_NOT_READY unless sent/accepted; 422 DOC_NO_EMAIL; queued in `erp_outbox` |
| `/sales/quotes/:id/print` | GET | same | | `{html, no}` |
| `/procurement/pos/:id/email` | POST | admin, manager, purchasing | `{to?}` (defaults to the supplier email) | only confirmed or partial orders |
| `/procurement/pos/:id/print` | GET | same | | `{html, no}` |

## Procurement claims, import and export (`/erp/v1/procurement`)
| Path | Method | Roles | Body | Notes |
|---|---|---|---|---|
| `/claims` | GET, POST | list: admin, manager, purchasing, accounts; raise: admin, manager, purchasing | `{poId, kind: damaged/short/price/other, reason, lines[{p,q}] or amount}` | 409 CLM_OVER, CLM_NOT_RECEIVED, CLM_NOT_SHORT |
| `/claims/:id/send` | POST | admin, manager, purchasing | `{to?}` | queues an email when the supplier has an address |
| `/claims/:id/settle` | POST | admin, accounts | `{how: credit/refund, amount?, account?, date?}` | posts to the ledger; 409 CLM_STATE if not open or sent |
| `/claims/:id/close` | POST | admin, manager, purchasing | `{reason}` | |
| `/claims/export`, `/prices/export`, `/pos/export` | GET | view roles | | `{filename, csv}`, formula-safe |
| `/prices/import` | POST | admin, manager, purchasing | `{rows[{vendor,product,price,minq?,from?,to?}], commit?}` | dry run unless `commit: true`; all or nothing |

## Subcontracting (`/erp/v1/procurement/subcontracts`)
| Path | Method | Roles | Body | Notes |
|---|---|---|---|---|
| `/` | GET, POST | list: purchasing, manager, admin, warehouse, accounts; create: admin, manager, purchasing | `{branch, vendorId, product, qty, fee, due?, components[{p,q}], note?}` | |
| `/:id/send` | POST | admin, manager, purchasing, warehouse | `{loc}` | takes components out of stock; 409 SUB_STATE |
| `/:id/receive` | POST | same | `{qty, loc?, lot?}` | goods in at (component cost + fee) / qty; books the fee; 409 SUB_OVER |
| `/:id/close`, `/:id/cancel` | POST | close: floor roles; cancel: purchasing | | close puts unused components back |

## Product master, barcodes, requisitions, RFQs (erp/v1)
Products: `GET /products/scan?code=&context=&vendor=` (context-aware lookup by barcode, SKU, extra code or supplier code; unknown code returns `found:false`), `GET /products/barcode-check?code=`, `POST /products/barcode` (generate EAN-13 or Code 128), `GET /products/labels?ids=&copies=` (print page, Code 128), `POST /products/:id/register-code|duplicate|approve|variants`, `GET /products/:id/variants`. Master fields (brand, manufacturer, units, suppliers with own codes and prices, controls, stock limits, status) are validated on the server; a selling price below `minSell` is refused on sales for everyone but admin; inactive/archived products cannot be sold or requested.
Procurement: `POST /procurement/requests` (lines by product id, SKU or barcode, unit and base-unit quantity), `GET /procurement/requests/suggest`, `POST /procurement/requests/import` (`check:true` validates only), `GET|POST /procurement/rfqs`, `GET /procurement/rfqs/:id`, `POST /procurement/rfqs/:id/send|quote|award|cancel`, `GET /procurement/rfqs/:id/print|compare`. An RFQ starts from an approved requisition or directly; award creates draft purchase orders, and choosing a supplier that is not the cheapest for an item needs a reason. Expired quotations cannot be awarded.

## Purchase destination and receiving sheets (erp/v1/procurement)
A purchase order now records where the goods land: `destKind` `warehouse` (receiving bay) or `shop` (the shop floor location), chosen by the branch on the order. `POST /pos` accepts `destKind`; it is refused if the branch is the other kind or has no receiving bay / shop floor.
Receiving sheets: `POST /receipts {poId}` (prefilled from what is still due), `GET /receipts?po=&status=`, `GET /receipts/:id`, `POST /receipts/:id/save` (received, rejected with reason, cost with reason when it differs from the order, lot/expiry, piece markup and pack markups; selling prices are computed by the server), `POST /receipts/:id/submit` ("Received", locks for review), `POST /receipts/:id/validate` (manager or admin, not the person who submitted unless admin: posts stock through the warehouse receive function, updates the order, and for a shop floor pushes the new cost and selling prices to the product with an audit record), `POST /receipts/:id/send-back|cancel`. Returns, credit notes, bills and settlement are the existing `/returns`, `/bills` and `/pos/:id/settle`.
