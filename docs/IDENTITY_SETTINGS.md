# Sign-in security: what the server does, and what you must switch on in Supabase

## Built and tested (migration 016, `/erp/v1/auth/*`)
- **Sign-in history.** Every successful sign-in from the app is recorded (time, address, device). Each user sees their own; an administrator sees everyone's (Settings, "Sign-in history and locks").
- **Failed sign-ins.** The app reports wrong-password attempts. The answer never says whether a username exists. Reports are limited to 20 a minute per address.
- **Automatic lock.** 5 reported failures in 15 minutes lock the account for 15 minutes. A successful sign-in or an administrator unlock resets the count.
- **Manual lock and unlock** by an administrator (not yourself), audited.
- **A locked user is refused on every `/erp/v1` call** (HTTP 423). A deactivated user is already refused by the WMS, manufacturing, report and ERP gateways.

## Limits you should know
- People sign in straight to Supabase. This server cannot stop password guesses sent directly to Supabase, and the lock only covers the server's `/erp/v1` API (not yet the WMS, manufacturing and report APIs). A person who is locked can still sign in to the app's browser data until module migration moves that data to the server.
- Failures are reported by our app. A hand-made attacker request does not have to report itself.

## Switch these on in Supabase (Authentication settings)
1. Rate limits: keep the default sign-in limits on; lower them if you wish.
2. Password policy: set minimum length (12 recommended) and require mixed characters / leaked-password check (Authentication, Policies / Providers, Email).
3. CAPTCHA protection against bots (Authentication, Attack Protection).
4. Multi-factor authentication: enable TOTP (Authentication, Multi-Factor). The app now has a My security page (authenticator-app setup) and asks for the code at sign-in; the server does not itself enforce it.
5. Session lifetime and single-session rules (Authentication, Sessions; some need a paid plan).
Session list and "sign out other devices" are not built. Supabase keeps sessions; listing them needs the Supabase admin API (service-role key), which must never be in the browser, so it will be a server job later.
