# ASO-TECH integration register

Status words: **Built and tested locally** (against a stand-in service), **Built, not tested live**, **Not built**. No integration below has been tested against the real provider by me.

| Integration | Purpose | Where | Secrets (server side only) | Status |
|---|---|---|---|---|
| Supabase Auth | sign-in, tokens, MFA | browser + `wms/auth.js` | anon key in `config.js` (public by design); `SUPABASE_SERVICE_KEY` on Render only for create-user and password reset | Token verification tested with a stand-in; user creation tested with a stand-in login service |
| Supabase Postgres | data | all | `DATABASE_URL` on Render | Tested on local Postgres |
| Vercel | hosts the web app | `docs/VERCEL_AND_RENDER_SETUP.md` | `ASO_SUPABASE_URL`, `ASO_SUPABASE_ANON_KEY`, `ASO_SERVER_URL` | Not deployed by me |
| Render | runs `render-server` | `ERP_RENDER_SETUP.md` | see setup doc | Not deployed by me |
| Paystack | card payment for the online store | `supabase/functions/paystack-*` | Paystack secret in Edge Function secrets | Built; webhook checks signature, re-asks Paystack, matches amount; not tested live |
| Email (Resend style API) | notices and approval copies | `render-server/erp/notify.js` | `RESEND_API_KEY`, `EMAIL_FROM` | Tested with a stand-in provider; queue, retry (5 tries) and failure marking |
| SMS (Twilio style API) | text notices | `notify.js` | `TWILIO_SID`, `TWILIO_TOKEN`, `SMS_FROM` | Tested only for "stays queued with no provider"; send path built |
| Anthropic API | AI agents | `render-server/server.js` (`runAgent`) | `ANTHROPIC_API_KEY` | Built; without a key the run is recorded as an error; not tested live |
| Webhooks and API keys | outgoing events and external access | `supabase/functions/api`, `webhook-dispatch`, `ERP_API_AND_WEBHOOKS.md` | per-key secrets | Built and tested locally |
| Receipt printers, barcode scanners, label printers | POS and warehouse | browser print and camera/keyboard scanning | none | Not tested on real hardware |
| Machines and sensors (manufacturing) | shop floor | none | none | **Not built.** No machine data is shown; nothing simulated is presented as real. |
| Bank feeds, tax authority, carriers, GPS | — | none | none | Not built |

## Rule
A provider key is only ever read from the server environment, never returned by an API, never in the repo. If a provider is missing the screen says so in plain words and work continues without it (messages wait in the outbox).
