# Welcome email

Default off, add-only. When enabled, creating a user from the Admin "New user" dialog (`POST /api/users`) sends
that person a branded Phasewick welcome email with their starting password and the Phasewick Guide PDF attached, and marks
the account `must_change_password=1` so they are forced onto the set-new-password screen before they can use
anything else.

## What it does

1. An Admin fills in the "New user" dialog, including the **starting password** they type there (never a
   server-generated one).
2. `POST /api/users` creates the user exactly as before, then:
   - sets `must_change_password = 1` on that row, and
   - if the welcome email flag is on, calls `sendWelcomeEmail` (`app/src/welcome-email.ts`) with the admin-typed
     password.
3. The email (`app/src/welcome-email-template.ts`) carries the sign-in link, the username, the starting password,
   and the Phasewick Guide PDF as a normal attachment plus one inline logo (`cid:phasewick-mark`).
4. The new user signs in with that password. The existing `must_change_password` gate (the `onRequest` hook in
   `app.ts`, already used for the owner-only seed) answers 403 `password_change_required` for every `/api/` route
   except the handful needed to sign in, check `/api/auth/me`, and change the password — so they land on the
   set-new-password screen and nothing else works until `POST /api/account/password` clears the flag.
5. A send failure (no mailer configured, missing attachments, a provider error, or a timeout) never blocks user
   creation: the user is still created with `must_change_password=1`, and the Admin sees a small notice naming the
   reason in plain words, with instructions to share the password directly.

## Flags (all default off)

| Var | Effect |
| --- | --- |
| `WELCOME_EMAIL_ENABLED` | Turns on the email and implies `forcePasswordChangeOnCreate` (the email promises a forced change). |
| `FORCE_PASSWORD_CHANGE_ON_CREATE` | Forces `must_change_password=1` on new users even with the email off. |
| `WELCOME_EMAIL_FROM` | From address. Falls back to `welcome@crmpicks.org` when unset or not a valid email address. |
| `WELCOME_EMAIL_REPLY_TO` | Optional Reply-To address. Empty by default; when set, the email's footer line invites a reply instead of pointing only to "your Phasewick administrator". |

The Node app (`app/`) understands the same flags (`app/src/config.ts`) but nothing wires a real mailer to it in
production — the feature is deployed through the Worker only. `wrangler.jsonc` sets only
`FORCE_PASSWORD_CHANGE_ON_CREATE` (see the end of this page).

## One-time Cloudflare setup

1. Upgrade the Cloudflare account to **Workers Paid** (required for a `send_email` binding).
2. In the dashboard: **Email > Email Sending**, onboard the sending domain `crmpicks.org` (this verifies
   SPF/DKIM/DMARC for that domain).
3. Optional: **Email > Email Routing** on `crmpicks.org`, then set `WELCOME_EMAIL_REPLY_TO` to a routed address so
   replies reach a real inbox. Leave it unset to omit the "reply to this email" line.
4. Add the `EMAIL` binding (`"send_email": [{ "name": "EMAIL" }]`) and the vars above to `wrangler.jsonc`, add
   `--email-assets` to its build command, and deploy.

Without step 1–2 done, `env.EMAIL` is absent or unusable, `sendWelcomeEmail` resolves
`{ sent: false, reason: "no_mailer" }`, and the user is still created normally.

## How the PDF and logo are bundled

`worker/src/brands/iqsig/email-assets/{Phasewick-Guide.pdf,phasewick-mark.png}` are embedded into the Worker bundle
as base64 by `worker/scripts/build-assets.mjs`, but **only** when that script runs with `--email-assets` (or
`WELCOME_EMAIL_ASSETS=1`) — the output file (`src/generated/email-assets.ts`, gitignored) is otherwise `{}`.
These two files are not in this repository yet. Until they are added, `--email-assets` embeds nothing and prints a
note, and the email reports `no_assets` instead of sending. `worker/src/index.ts` decodes and caches them once per
isolate and passes them to `buildApp` as `extra.loadAssets`; `worker/src/welcome-mailer.ts` adapts the shared
`Mailer` interface onto the Cloudflare `send_email` binding (`extra.mailer`).

## How the temporary password is handled

- It is read once from the request body (`b.password`, the value the Admin typed) to build the email, and never
  stored anywhere in plaintext — only its password hash goes into `users.password_hash`.
- It is never written to `activity_log` (the existing `user_create` entry only ever carried `email`, `name`,
  `role`).
- It is never written to `console.log`/`console.error`. On a send failure, `sendWelcomeEmail` logs a fixed message
  plus an error code/name only — never the provider error's own `.message`, which could itself echo the password
  or the recipient address back into the logs.

## Limits

- One recipient per call (the new user); no CC/BCC.
- Plain HTML + attachments, no tracking pixels or click tracking.
- `timeoutMs` (default 10000ms) bounds how long `sendWelcomeEmail` waits for the mailer before giving up and
  reporting `{ sent: false, reason: "timeout" }`; creation and the forced password change are unaffected either way.

## How to test

- `app/test/welcome-email.test.ts` and `worker/test/welcome-email.test.ts` cover config defaults, HTML escaping,
  attachments, the forced-password-change end-to-end flow, and every failure mode (no mailer, no assets, send
  failure, timeout) with a fake in-memory `Mailer`/`loadAssets` passed as `extra.mailer` / `extra.loadAssets` to
  `setup()`.
- `worker/test/welcome-email-build.test.ts` runs `build-assets.mjs` into a temp `--out` directory, with and
  without `--email-assets`, and checks the worker mailer adapter's call shape.
- No test ever sends a real email: the `Mailer` is always a test double, and no secrets are needed to run the
  suites.

## Current setting on iqsig.crmpicks.org — account setup only, auto-send stays off

The email (`app/src/welcome-email.ts` / `welcome-email-template.ts`) has subject "Welcome to Phasewick", From name
"Phasewick", attachments `Phasewick-Guide.pdf` plus an inline `cid:phasewick-mark`, the wordmark "Phase"/"wick" in
`#1b1443`/`#f95e08`, and the "Your next follow-up, first." tagline used on the Phasewick login page.

| Var | iqsig | Effect |
| --- | --- | --- |
| `FORCE_PASSWORD_CHANGE_ON_CREATE` | `"1"` | New users must set a password on first sign-in — the account-setup half of this feature. |
| `WELCOME_EMAIL_ENABLED` | unset | Auto-send stays **off**: a `send_email` binding needs Cloudflare Workers Paid. The build command carries no `--email-assets`, so no asset bytes are embedded. |

Until auto-send is turned on, an Admin shares the starting password with each new user directly.
