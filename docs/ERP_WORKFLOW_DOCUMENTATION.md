# Operations engine and workflows

The engine is deterministic: fixed rules over the real records. It is not a language model. It never confirms a purchase order, pays a bill, posts a journal, writes stock off or changes permissions.

## Autonomy levels (Operations, Command centre)

| Level | What the engine does |
|---|---|
| 0 | Detects and reports. Creates nothing. |
| 1 | Shows recommendations. Creates nothing. (default) |
| 2 | Creates tasks for the responsible role, purchase requests for low stock, and escalates overdue tasks |
| 3 | As level 2, and turns approved purchase requests into draft RFQs (a person still confirms the RFQ) |

## Rules

| Rule | Trigger | Assigned to | Priority |
|---|---|---|---|
| Low stock | On hand plus on order at or below reorder level, or less than lead time plus safety days of cover at the recent selling rate | Purchasing | High, urgent if zero |
| Negative stock | On hand below zero | Manager | Urgent |
| Overdue customer payment | Invoice past its due date, grouped by customer | Accounts | High after 30 days |
| Overdue supplier bill | Bill past due, grouped by supplier | Accounts | Normal |
| Late delivery | Confirmed or partial order older than the lead time with units outstanding | Purchasing | High |
| Order not dispatched | Delivery order still draft, picked or loaded after 2 days | Warehouse | High |
| Transfer not received | In transit for more than 3 days | Warehouse | High |
| Expiring stock | Lot expires within 30 days | Warehouse | High, urgent if expired |
| Quotation expiring | Sent quotation valid until within 3 days | Sales | Normal |
| Unusual cost change | Latest receipt cost differs by more than 25% | Purchasing | Normal |
| Overdue task | Open task past its deadline | Manager (new task), then task becomes urgent after 3 more days | High |

## Safeguards

- **No duplicates:** each exception has a key. A task with that key is not created again while it is open or was completed in the last 3 days. Automatic task IDs are fixed per key and day, so two devices running the engine create one task, not two.
- **Execution record:** every run has an ID and is stored (found, tasks, requests, escalations, RFQs) and shown in the Engine log tab.
- **Audit trail:** every task, request and escalation the engine makes is written to the audit log.
- **Evidence:** automatic, high and urgent tasks cannot be closed without a completion note.
- **When it runs:** every 10 minutes while a manager or administrator is signed in at Level 2 or above, and on Run now. With no server, it does not run when nobody is signed in.

## Example: low stock

1. Rule detects a product at or below its reorder level.
2. The recommendation uses the last 60 days of sales, stock on hand and orders already on the way, and explains each figure.
3. Level 2 creates a task for Purchasing and a purchase request (pending).
4. A manager approves the request in Operations, Approvals.
5. Level 3 (or the Make RFQ button) creates draft RFQs grouped by vendor.
6. A person confirms the RFQ; receiving, bills and payment follow the existing flow and accounting postings.
7. The task is closed with a note.
