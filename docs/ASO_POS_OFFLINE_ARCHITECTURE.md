# ASO-TECH POS offline architecture

POS is the one department that keeps working with no network. Everything else needs the server.

## How a till works offline
1. Every sale, hold, till session and cash movement is written to IndexedDB on the device first (the store `stockroom`), then queued as "waiting to save".
2. Stock moves, journals and the invoice for a credit sale are made on the device at the moment of sale so the till, receipts and today's reports are right offline.
3. When the network returns the queue uploads. Confirmed state is kept in its own store (`stockroom_sync`), so a restart neither re-sends nor loses track.
4. The status bar shows how many records are waiting. After 24 hours unsynced it turns into a warning: connect and download a backup.
5. Once a day, and on login, reconnect and app open, the device pulls, pushes, checks the last 60 records of each main collection exist on the server and resends any missing. Only when that is clean does the history window roll old data into opening balances (`HIGH_VOLUME_SYNC.md`).
6. Offline sign-in works for people who signed in on that device before.

## Over-selling offline
A till cannot know other tills' sales while offline. The server catches the difference when the sale arrives: negative stock is accepted into a review queue as an exception, never silently dropped (`ASO_POS_SYNC_GATEWAY.md`).

## POS role
The Cashier role sees only the Point of Sale: sell, open and close the till. No reports, products list, discounts, refunds or other modules. POS Supervisor adds approvals.

## What a web app cannot do
It cannot sync while closed, or with the phone off. Data stays safe on the device meanwhile and nothing is trimmed until the server holds it.

## Tested
Locally: sync safety and history-window tests, the 1,000,000-sale load test (`HIGH_VOLUME_LOAD.md`), offline sign-in, the over-selling guard. Not tested on real tills, phones or receipt printers.
