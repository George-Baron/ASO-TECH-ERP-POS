# ASO-TECH operations runbook

For the person who looks after the system day to day. Warehouse-specific recovery steps are also in `WMS_ROLLBACK_AND_RUNBOOK.md`.

## Daily (5 minutes)
1. Open Administration → Messages: nothing stuck in `failed`; "queued" only if no provider is set.
2. Sales → Till uploads: review exceptions (price differs, negative stock, gift card/coupon problems, credit limit). Resolve each with a note.
3. Inbox: approvals waiting (purchase orders, adjustments, payroll, refunds). Approve or reject; delegate if away.
4. Reports → Key figures: receivables over 90 days, overdue tickets, cash.
5. Each shop: the status bar must not say "waiting to save" for more than a day.

## Weekly
- Download a full backup and check it (`ASO_BACKUP_AND_DISASTER_RECOVERY.md`).
- Administration → Sign-ins: look for repeated failures or unknown places; lock an account if needed.
- Inventory (server) → checks tab: quality and reconcile lines must be clean; Accounting → trial balance balances.
- Administration → AI suggestions: accept or dismiss what is waiting.

## Monthly
- Close the accounting period (Accounting → Periods) after bank reconciliation and payroll posting. A closed period refuses new journals.
- Payroll: prepare, a second person verifies, post, pay (a person cannot verify their own run).
- Review Administration → Access: people who left are switched off (Users → Switch off); people changed role.
- Reports → Who owes us / Who we owe against the control accounts in the trial balance.

## People
- New staff: Administration → Users → New user (needs `SUPABASE_SERVICE_KEY` on Render; otherwise create them in Settings → Users & roles). Choose role and branch; give the password privately; ask them to turn on two-step sign-in in My security.
- Leaver: Switch off the same day (also blocks the login). Never delete users.
- Forgotten password: Users → Reset password.
- Locked account: Users → Unlock.
- Someone must not see a module: Access → Switch off a module.

## Branches, numbers, settings
Administration → Branches (code cannot change), Numbering (counters only move forward), Settings (named values with limits). Every change is audited (Audit log tab).

## Moving a module to the server screens
Administration → Cut-over, one module at a time, after checking its figures against the old screen (`ASO_HISTORICAL_DATA_MIGRATION.md`). Revert is one click. Do not cut over Sales or Procurement while tills still sync the old way and you rely on their old screens.

## Scheduled jobs (Render, `ENABLE_TIMERS=1`)
Approval reminders and expiries, message outbox (every minute), AI agents (daily, only if switched on), webhooks, nightly report summaries. Last run and result are in the table `server_jobs`; the warehouse command centre shows an operations status line.

## When something is wrong
| Symptom | Check | Action |
|---|---|---|
| Everyone sees "server not reachable" | Render dashboard; `/erp/v1/health` | restart or redeploy; tills keep selling |
| Login error about a key | `ASO_DEPLOYMENT_GUIDE.md` | fix the Vercel variable, redeploy |
| A person is refused "switched off" | Administration → Access | switch the module back on |
| 423 "locked" | Administration → Users | Unlock |
| Journal refused "period closed" | Accounting → Periods | reopen only with accountant approval |
| Sale refused at upload | Sales → Till uploads message | fix the cause (product, shop location, payment) and resend |
| Stock and ledger differ | Inventory → checks → reconcile | do not edit moves; post an approved adjustment |
| Messages stay queued | Administration → Messages | set provider variables on Render |
| Duplicate document number worry | Administration → Numbering | counters only move forward; numbers cannot repeat |

## Escalation
Keep the request id from the error message (`request_id`); it finds the audit row and the server log line.
