# Hosting

## Recommendation
Put the app (`index.html`, `store.html`, `portal.html`, `apply.html`, `config.js`, `sw.js`, `supabase.js`, `591.supabase.js`) on **Vercel**, keep **Supabase** as the database, and use **Render** only if you want the optional background server (API, webhooks, scheduled engine) described in `ERP_RENDER_SETUP.md`.

Why: the app is plain files. It talks straight to Supabase from the browser, so it needs no server of its own. Vercel serves static files quickly, deploys by itself every time you upload to GitHub, gives free HTTPS and lets you attach your own domain. Render is a good fit for a Node server, not for static files. GitHub Pages also works today and can stay as a second copy.

## Steps for Vercel (about 10 minutes)
1. Sign in at vercel.com with your GitHub account. Choose Add New, Project, and pick the `ASO-TECH-ERP-POS` repository.
2. Framework preset: **Other**. Build command: leave empty. Output directory: leave empty (the repository root is the site).
3. Deploy. You get an address like `your-project.vercel.app`.
4. Settings, Domains: add your own domain and follow the two DNS lines Vercel shows. HTTPS is automatic.
5. In Supabase, Authentication, URL Configuration: set the Site URL to your new address and add it under Redirect URLs.
6. If you use the online store with Paystack, set the secret `ALLOWED_ORIGIN` to the new address (`supabase secrets set ALLOWED_ORIGIN=https://your-domain`) and add the address to the Paystack dashboard.
7. Open the site, sign in, then Settings, Check database setup, and confirm nothing is missing.

`vercel.json` in the repository adds three safe headers and makes sure `sw.js` (the offline cache) is never served stale.

## What does not move
Your data stays in Supabase. Moving the site does not touch it. Each device keeps its own offline copy and syncs as before, so users must open the new address once while online. Tills keep working on the old address until then.

## Cost notes
Vercel and Supabase both have free plans that are enough for testing. For a live business, check each plan's limits for database size, daily backups and number of users before the buyer's launch. Supabase's free plan does not include automatic backups you can restore from, so use the paid plan or the app's own backup download (see `BACKUP_AND_RESTORE.md`).
