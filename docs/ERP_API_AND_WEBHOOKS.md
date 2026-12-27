# API, webhooks and AI planner: setup

Status: written and logic-tested, **not yet run on a live Supabase project**. Do the steps on a test project first.

## 0. Database
Run `supabase_phase3.sql` in the Supabase SQL Editor (after `supabase_setup.sql` and `supabase_batch3.sql`). Safe to run twice.
Rollback: `drop trigger records_webhooks on public.records;` then drop the new tables and functions. Nothing existing is changed except the read/insert/update policies and `role_may_write` (re-run `supabase_batch3.sql` to restore the old versions).

## 1. Deploy the functions
Install the Supabase CLI, link your project, then from the repository root:
```
supabase functions deploy api --no-verify-jwt
supabase functions deploy webhook-dispatch --no-verify-jwt
supabase functions deploy ai-agent --no-verify-jwt
supabase secrets set CRON_SECRET=<a long random text>
supabase secrets set ANTHROPIC_API_KEY=<your key>     # only for the AI planner
```
The service-role key is provided to the functions by Supabase itself. Never put it in `index.html` or `config.js`.

## 2. API keys
Signed in as the administrator, run in the SQL editor (or call as an RPC):
```
select create_api_key('accounting sync', array['sales','products','invoices'], false);
```
The key is shown once. Only its hash is stored. Use `true` as the third argument to allow writes (never allowed for `journals`, `moves`). HR, payroll, users, settings, sessions and audit can never be opened.
```
curl -H "Authorization: Bearer asot_..." "https://<project>.supabase.co/functions/v1/api/sales?limit=100&since=0"
curl -X PUT -H "Authorization: Bearer asot_..." -d '{"name":"Widget"}' ".../api/products/<id>"
```
Revoke a key: `update api_keys set active=false where name='accounting sync';`

## 3. Webhooks
```
select create_webhook('https://your-server.example/hook', array['sales.created','invoices.*']);
```
Returns the signing secret (shown once). Events look like `sales.created`, `po.updated`, or `*`. Schedule the dispatcher every minute:
```
curl -X POST -H "x-cron-secret: <CRON_SECRET>" https://<project>.supabase.co/functions/v1/webhook-dispatch
```
Each delivery carries `X-ASOT-Signature: t=<unix seconds>,v1=<hex>` where v1 = HMAC-SHA256(secret, `${t}.${body}`). Reject if the time is more than 5 minutes old. Failed deliveries retry after 2, 4, 8, 16, 32 minutes, then stop (status `failed`, visible in `webhook_deliveries`).

## 4. AI planners (inventory, demand, finance, sales, hr)
All five agents start **switched off**. Switch one on and choose its level (admin, SQL editor):
```
update ai_config set enabled = true, level = 1, daily_cap = 10 where agent = 'inventory';
```
| Level | What the agent may do |
|---|---|
| 0 observe | Read the facts and record them in `ai_runs`. No model call |
| 1 suggest | Create tasks for people (Operations > Tasks) |
| 2 draft | Also create **pending** purchase requests (a person approves them) and draft message text inside tasks. Nothing is sent |
| 3 escalate | Also raise AI tasks that stayed open 3 days to the manager |
| 4 self-maintain | Also close AI tasks whose product or customer no longer appears in the facts |

No level can post journals, pay, confirm or receive orders, or change stock: those actions do not exist in the function. The model only sees compact facts (HR facts are counts, never names or salaries). Its answer is validated: a task must reference an id that is in the facts, and a purchase request quantity may not exceed three times what the facts support.
```
curl -X POST -H "x-cron-secret: <CRON_SECRET>" -d '{"agent":"demand"}' https://<project>.supabase.co/functions/v1/ai-agent
curl -X POST -H "x-cron-secret: <CRON_SECRET>" -d '{"agent":"all"}'    https://<project>.supabase.co/functions/v1/ai-agent
```
The demand forecast is a plain 28-day moving average computed in SQL; the model only ranks and explains it. Customer names and overdue amounts are sent to the model by the finance and sales agents. Leave those two switched off if that is not acceptable. Every run is recorded in `ai_runs`.

## Tests
`node --test supabase/functions/_shared/lib.test.mjs`
