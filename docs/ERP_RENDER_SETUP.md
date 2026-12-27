# Running the background server on Render

**Status: written and tested against a local Postgres 16 with this project's SQL files (13 tests pass). Not run on a real Render or Supabase account.**

## What it is, and what it is not
- The POS and the whole app talk **only to Supabase**. Every sale is saved on the device first and synced when the network is back. **Nothing in the app calls Render.** If Render is asleep, down or being redeployed, selling, stock, invoicing and accounting carry on exactly as before.
- Render runs one small Node service (`render-server/`) that does the work nobody should wait for:
  - the **API** (`/api/<collection>`) for other systems, with API keys made in the app;
  - **webhook delivery** with signing and retries;
  - **AI planners** (inventory, demand, finance, sales, HR), at the autonomy level the administrator chose;
  - a **scheduled engine** that raises tasks for low stock, negative stock, overdue customers and overdue tasks.
- One database only: the same Supabase project. Do not create a second database.

## What each failure does
| Failure | What happens |
|---|---|
| Render asleep, down or redeploying | Nothing visible in the app. Webhooks and AI runs wait, then catch up on the next call. |
| Supabase unreachable | POS sells on the device and syncs later. The server's `/health` shows `db:false`. |
| Phone or shop internet down | POS sells offline. Same as always. |
| The AI model is down or the key is missing | The run is logged as an error and nothing is created. |
| Two ticks at the same time | One runs, the other is skipped (database lock). |

## One-time setup
1. In Supabase run `supabase_setup.sql`, `supabase_batch3.sql`, `supabase_phase3.sql` (already done if you followed SETUP.md).
2. In Supabase open **Project settings → Database → Connection string** and copy the **Session pooler** URI (it ends `...pooler.supabase.com:5432/postgres`). Put your database password in it. Do not use the anon key here; this server needs the database connection because it runs the server-only functions.
3. On Render choose **New → Web Service**, connect your GitHub repo, and set:
   - **Root directory:** `render-server`
   - **Build command:** `npm install`
   - **Start command:** `node server.js`
   - **Health check path:** `/health`
4. Add these **environment variables** (Render → Environment). Keep them only here: never in `config.js`, never in GitHub, never in the app.

| Name | Value |
|---|---|
| `DATABASE_URL` | the pooler URI from step 2 |
| `CRON_SECRET` | a long random string (30+ characters). Anyone with it can start jobs. |
| `ENGINE_LEVEL` | `0` off (default), `1` tasks and escalation, `2` also draft purchase requests for a person to approve |
| `ANTHROPIC_API_KEY` | only if you turn an AI planner on |
| `AI_MODEL` | optional, defaults to `claude-sonnet-5-5` |
| `ENABLE_TIMERS` | `1` makes the service run its own timer once a minute (works only while the service is awake) |
| `WEBHOOK_ALLOW_PRIVATE` | leave unset. `1` allows private addresses (testing only). |
| `API_RATE_PER_MIN` | optional, default 120 per key |

5. Deploy. Open `https://<your-service>.onrender.com/health`. You should see `{"ok":true,"db":true,...}`.

## Keeping it running
Render's free web service sleeps after about 15 minutes without traffic. Choose one:
- **Render Cron Job** (paid, simplest): command `curl -fsS -X POST -H "x-cron-secret: $CRON_SECRET" https://<your-service>.onrender.com/jobs/tick` every 5 minutes.
- **A free pinger** (for example any uptime or cron-job service) that sends that same POST every 5 minutes.
- **A paid always-on instance** with `ENABLE_TIMERS=1`.
`/jobs/tick` is safe to call as often as you like. It always sends due webhooks, runs the engine at most every 30 minutes and each enabled AI planner at most every 24 hours.

## Endpoints
- `GET /health` (no secret)
- `GET|PUT /api/<collection>[/<id>]` with `Authorization: Bearer asot_...` (keys are made in the app under Settings; same permissions as the Edge Function: HR, payroll, users and settings are never exposed; journals and stock moves can be read but never written)
- `POST /jobs/tick`, `/jobs/webhooks`, `/jobs/engine`, `/jobs/ai` with body `{"agent":"inventory"}` (or `"all"`), each needing header `x-cron-secret`

## Safety limits (all tested)
- The AI and the engine can create **tasks and pending purchase requests only**. They cannot post journals, pay, confirm or receive orders or change stock. A person approves every request.
- AI answers are validated; invented product or customer ids, oversized quantities and unknown owners are rejected. Each agent has a daily cap.
- The engine does nothing until you set `ENGINE_LEVEL` above 0. AI planners stay off until an administrator enables each one.
- Webhooks are HTTPS only, signed (`x-asot-signature`), 10 second timeout, no redirects, private addresses refused, retries with growing delay, up to 6 tries.
- API keys are stored hashed; 120 requests a minute per key; 1 MB body limit.

## If you would rather not run Render
The same three jobs exist as Supabase Edge Functions (`supabase/functions`, see `ERP_API_AND_WEBHOOKS.md`). Use one or the other, not both, for webhooks and AI.

## Not proven
Real Render and Supabase accounts, the free tier's cold-start behaviour, a real Anthropic call, a real outside webhook receiver, and load.
