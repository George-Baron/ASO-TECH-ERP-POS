# ASO-TECH SERVICES: set it up as a brand-new app

You need: a free GitHub account, a free Supabase account, a computer with a browser. About 20 minutes. No coding.

## What is in this folder

| File | What it is |
| --- | --- |
| `index.html` | The whole app |
| `sw.js` | Lets the app reopen and sell with no internet |
| `config.js` | Where YOUR Supabase address and key go (empty at first) |
| `supabase.js`, `591.supabase.js` | The Supabase connector library. Do not edit. |
| `supabase_all.sql` | The database setup. Run once in Supabase. |
| `SETUP.md` | This guide |

All five app files (`index.html`, `sw.js`, `config.js`, `supabase.js`, `591.supabase.js`) must sit together in the same folder of your website.

## Part 1: Create the database (Supabase)

1. Go to supabase.com, sign up, and click **New project**. Give it a name (for example `my-shop`), set a database password and keep it safe, choose the region nearest your shops, and click **Create**. Wait about two minutes.
2. In the left menu open **SQL Editor** and click **New query**.
3. Open `supabase_all.sql` in a text editor, copy everything, paste it into the query box and click **Run**. It should end with "Success". It is safe to run again if you are unsure.
4. Open **Authentication** then **Sign In / Providers** then **Email**. Turn **Confirm email** OFF and save. (Staff sign in with usernames, so there is no inbox to confirm from.)
5. Open **Project Settings** then **API**. Copy two things: the **Project URL** and the **anon public** key. Do NOT copy or use the `service_role` key anywhere.

## Part 2: Connect the app to your database

1. Open `config.js` in a text editor (Notepad is fine).
2. Paste the Project URL between the quotes after `url:` and the anon key between the quotes after `key:`. Save the file.

It should look like this:

    window.ASO_CONFIG = {
      url: 'https://abcdxyz.supabase.co',
      key: 'eyJhbGciOi...'
    };

## Part 3: Put the app online (GitHub Pages)

1. Sign in at github.com and click **New repository**. Name it (for example `my-shop`), choose **Public**, tick **Add a README**, and create it.
2. Click **Add file** then **Upload files**. Drag in all five app files: `index.html`, `sw.js`, `config.js`, `supabase.js`, `591.supabase.js`. (Keeping `supabase_all.sql` and `SETUP.md` there is optional.) Click **Commit changes**.
3. Open **Settings** then **Pages**. Under **Build and deployment** choose **Deploy from a branch**, branch **main**, folder **/ (root)**, and **Save**.
4. After one to two minutes the page shows your address: `https://YOUR-ACCOUNT.github.io/my-shop/`. Open it.

## Part 4: First sign-in

1. On first open the app asks you to create the administrator (name, username, password). Do this yourself, before you share the link with anyone.
2. Go to **Settings** and fill in your company name, address, phone, email, TIN, receipt footer, logo and receipt paper width.
3. Add your **branches**, then add **users** (username, password, role, branch). Roles: Administrator, Manager, Purchasing, Warehouse, Sales/POS, Accounts.
4. Load your data with the import wizard (Settings, or the Products page): products, customers and suppliers, opening stock, opening balances, unpaid invoices and bills. Each file is checked first; nothing loads if any row has an error.

## Part 5: Check it works before real use

- [ ] Sign in as each role and confirm each sees only their pages.
- [ ] Make a test sale at the POS, a return, and a purchase with receiving.
- [ ] Open the site on a second device and check the sale appears within about 20 seconds.
- [ ] Turn off the internet on one device, make a sale, turn it back on, and check it syncs.
- [ ] Print one receipt on your real printer.
- [ ] Download a backup (Settings) and keep it somewhere outside Supabase.

## Updating the app later

Replace `index.html` (and `sw.js` if it changed) in the GitHub repository using **Add file, Upload files**. Keep your own `config.js`. Users get the new version the next time they open the site while online.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Page is blank or says the app is not found | Pages takes up to two minutes. Check that `index.html` is in the repository root, not inside a folder. |
| Works but data is not shared between devices | `config.js` still has empty quotes, or the URL/key was pasted wrongly. Re-check Part 2. |
| "Invalid login" for a correct password | Confirm email must be OFF (Part 1, step 4). An administrator can reset a password under Settings, Users. |
| Supabase says a project is paused | Free projects pause after about a week with no use. Open the project and click Restore. |
| After an update, old screens appear | Close all tabs of the site and reopen it while online. |

## Safety rules

- Never put the `service_role` key in any file. The anon key is designed to be public.
- Create the administrator before sharing the link.
- Keep a regular backup file and use Supabase's own backups as well.
- Email and SMS alerts open the user's own email, SMS or WhatsApp app with the message written; the app cannot send them by itself.

## Optional: API, webhooks and AI planner
`supabase_all.sql` already includes the phase 3 database upgrade. The functions in the `supabase` folder are optional and have not been run on a live project yet. Follow `docs/ERP_API_AND_WEBHOOKS.md` on a test project first.

## Optional: background server on Render
See docs/ERP_RENDER_SETUP.md. The POS never depends on it.
