# ASO-TECH deployment guide

Short version of `VERCEL_AND_RENDER_SETUP.md` (the detailed, step by step file) plus the order that avoids mistakes.

## Pieces and where each goes
| Piece | Host | Repo / folder |
|---|---|---|
| Web app (static) | Vercel (or GitHub Pages) | repo `George-Baron/ASO-TECH-ERP-POS`, branch `main`, root folder |
| Database + sign-in | Supabase | SQL files uploaded by you |
| Business server | Render (Node web service) | `render-server/` |
| Edge functions (optional: card payments, AI, webhooks) | Supabase | `supabase/functions/` |

## Order
1. **Supabase:** make or open the project. Upload the SQL files in the order in `ASO_DATABASE_MIGRATION_GUIDE.md`. Authentication: apply `IDENTITY_SETTINGS.md` (password policy, CAPTCHA, rate limits; turn on TOTP multi-factor if people will use two-step sign-in).
2. **Create the administrator** (Supabase Authentication → add user, then the matching `profiles` row with role `admin`) before sharing any link.
3. **Render:** new web service from the repo, root `render-server`, build `npm install`, start `node server.js`. Environment variables: `DATABASE_URL` (session pooler string), `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or the publishable key), `WMS_ALLOWED_ORIGIN` (your Vercel address), `CRON_SECRET` (a long random string you invent), optional `SUPABASE_SERVICE_KEY` (create users and reset passwords from Administration), `ASO_EMAIL_DOMAIN`, `RESEND_API_KEY` + `EMAIL_FROM`, `TWILIO_SID` + `TWILIO_TOKEN` + `SMS_FROM`, `ANTHROPIC_API_KEY`, `ENABLE_TIMERS`. Check `https://<render-address>/erp/v1/health`.
4. **Vercel:** import the repo; framework "Other"; no build command; environment variables `ASO_SUPABASE_URL`, `ASO_SUPABASE_ANON_KEY` (anon or publishable only), `ASO_SERVER_URL` (the Render address). Redeploy after any change to variables.
5. **Sign in** and run Settings → Check database setup.
6. **Edge functions** only if you use card payments or AI from Supabase: `supabase functions deploy <name>` and set their secrets in Supabase.

## The login error "No suitable key or wrong key type"
It means the key in the Vercel variable is not the kind the project expects. Use the **anon (starts `eyJ`) or publishable (starts `sb_publishable_`) key**, never a secret/service key; redeploy; if you moved the project to new signing keys use the publishable key.

## Rolling back
Web app: redeploy the previous Vercel deployment. Server: redeploy the previous Render deploy. Database: use `_down` files only on advice (`ERP_ROLLBACK_GUIDE.md`).

## Verified?
The build, tests and local runs are verified. **No deployment to Vercel, Render or Supabase was performed by me**; the deployment checks in `ASO_TESTING_AND_ACCEPTANCE.md` are yours to run.
