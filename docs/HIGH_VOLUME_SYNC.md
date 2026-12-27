# High-volume sync safety

How a busy shop keeps today's data on the device and everything else in the database, without losing records.

1. Every change is saved on the device first. A change counts as "waiting" until the database confirms it.
2. Confirmed state is stored in its own local store (`stockroom_sync`), so restarts do not re-send or lose track.
3. Status bar shows "N waiting to save". After 24 h unsynced it turns into a warning; the manager should connect and download a backup (Settings, Backup).
4. Once a day (and on login, reconnect, app open): pull, push, check the last 60 records of each main collection exist on the server, resend any missing.
5. Only after step 4 is clean, and nothing is refused, does the automatic roll-over shrink old history into opening balances.
6. Window: Settings, History window. 1 to 30 days cuts at the exact day; 31+ at month start. Old documents are then read from the database.

Limits: a web app cannot sync while closed or the phone is off. Data is safe on the device meanwhile; nothing is trimmed until the database has it.
