# Deploying ASO-TECH SERVICES: Vercel (website) + Render (server) + Supabase (database)

What goes where:
| Part | Host | Why |
|---|---|---|
| The website (index.html, js/, scan.html and the other pages) | **Vercel** | static files, global CDN, redeploys on every push to `main` |
| The server (`render-server/`: warehouse, manufacturing, reports, ERP gateway, timers) | **Render** (Node web service) | it is a long-running server with a database connection pool and timers, which Vercel's short-lived functions are not built for |
| Database, sign-in | **Supabase** | already in use |

## 1. Vercel variables (website). All three are optional; without them the committed `config.js` is published.
| Name | Value | Secret? |
|---|---|---|
| `ASO_SUPABASE_URL` | `https://<your-project>.supabase.co` | No |
| `ASO_SUPABASE_ANON_KEY` | Supabase > Project Settings > API > **anon / public** key | No (public by design). The build refuses a `service_role` key. |
| `ASO_SERVER_URL` | your Render address, e.g. `https://aso-tech-server.onrender.com` (no trailing slash) | No |

Set them for Production (and Preview if you use previews). Never add the service_role key to Vercel.

Project settings (already in `vercel.json`, nothing to type): Framework "Other", build command `node scripts/vercel-build.mjs`, output directory `dist`. The build publishes only website files, so server code, SQL files, tests and docs are not served.

## 2. Render variables (server). Set in Render > your service > Environment.
| Name | Required | Value |
|---|---|---|
| `DATABASE_URL` | yes | Supabase > Connect > **Session pooler** connection string (contains your database password) |
| `SUPABASE_URL` | yes | same as above |
| `SUPABASE_ANON_KEY` | yes | the anon key (the server uses it to verify sign-in tokens) |
| `WMS_ALLOWED_ORIGIN` | yes | your Vercel address, e.g. `https://aso-tech.vercel.app`. Add your own domain too when you attach one (comma-separated if several) |
| `CRON_SECRET` | yes | a long random string (30+ characters) you invent; protects the `/jobs/*` endpoints |
| `SUPABASE_SERVICE_KEY` | only to create users and reset passwords from Administration | the Supabase **service_role** key. Set it ONLY here in Render, never in Vercel, config.js or the repo. Leave it out and Administration shows a plain message; users can still be added in Settings. |
| `REQUIRE_MFA` | optional | `1` makes every server route refuse a person who has a verified authenticator unless they signed in with the second step (token claim `aal2`). People with no authenticator are not blocked, so enrol everyone on the Security page first. Not tried against live Supabase yet: test with one account before switching it on. |
| `ASO_EMAIL_DOMAIN` | optional | the fake email domain used for logins, default `aso-tech.app` (must match `emailDomain` in config.js) |
| `RESEND_API_KEY`, `EMAIL_FROM` | only for email notices | a Resend account key and a verified sender address |
| `TWILIO_SID`, `TWILIO_TOKEN`, `SMS_FROM` | only for text notices | Twilio account details |
| `ENABLE_TIMERS` | recommended | `1` (runs the scheduled jobs: approvals, summaries, alerts) |
| `ENGINE_LEVEL` | optional | `0` (default, AI agents off), `1`, `2` or `3` as you decide |
| `ANTHROPIC_API_KEY` | only for AI agents | your Anthropic key. Leave out to keep AI off |
| `AI_MODEL` | optional | model name for the agents (defaults to the one in the code) |
| `ALERT_WEBHOOK_SECRET` | only if alerts go to a webhook | random string used to sign alert webhooks |
| `PGSSL` / `DATABASE_CA` | optional | leave unset (default is fine for Supabase). `PGSSL=off` only for a local database |
| `API_RATE_PER_MIN`, `ERP_RATE_PER_MINUTE` | optional | request limits per user (defaults 120 / see docs) |
| `WEBHOOK_ALLOW_PRIVATE` | no | leave unset |
| `PORT` | no | Render sets it |

Render settings: Root directory `render-server`, build command `npm install`, start command `node server.js`, health check path `/health`.

## 3. Supabase settings to switch on (see docs/IDENTITY_SETTINGS.md)
Site URL and redirect URLs = your Vercel address; auth rate limits; password policy; optional CAPTCHA and MFA.

## 4. Order
1. Database files 01 to 35 (already done on your database).
2. Create the administrator account in Supabase.
3. Render: create the service, add the variables, deploy. Open `<render address>/health`: it should say `{"ok":true,"db":true}`.
4. Vercel: import the GitHub repo `George-Baron/ASO-TECH-SERVICES`, add the three variables, deploy.
5. Put the Vercel address into Render's `WMS_ALLOWED_ORIGIN` (step 3 again if you did not know it yet) and redeploy Render.
6. Sign in on the Vercel address. Settings > Server shows the server address, and the Stock (server) and Purchasing (server) pages should load.

Free Render services sleep when idle, so the first request after a pause is slow; use a paid instance for real use.
