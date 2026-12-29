> **Superseded (2026-12-29).** It describes the single-file browser app before the server migration. The authoritative document is [ASO_ENTERPRISE_SERVER_ARCHITECTURE.md](ASO_ENTERPRISE_SERVER_ARCHITECTURE.md). This file is kept as history and may be out of date.

# System architecture

- **Client:** one HTML file (`index.html`) holding all pages and logic. State lives in one object and is saved to IndexedDB on the device.
- **Backend:** Supabase (Postgres, Auth, Row Level Security). A generic `records` table stores each collection as JSON.
- **Sync:** each device pushes changed rows and polls every 20 seconds. A database guard ignores stale writes.
- **Offline:** a service worker caches the app. Offline sign-in uses a PBKDF2 verifier valid for 30 days.
- **Accounting:** every posting goes through one journal function; stock is a movement ledger; average cost is reconciled to the Inventory account.
- **Hosting:** GitHub Pages for the files. No server code runs anywhere, which keeps cost near zero and also means: no scheduled jobs, no email or SMS sending, no webhooks, no public API.
- **Operations layer (new):** rules engine, tasks, approvals and intelligence reports computed in the browser from the synced records.
