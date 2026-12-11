# Server hardening: CUI mode, idle sign-out, real visitor addresses and encrypted backups

These settings sit beside the sign-in security in [auth.md](auth.md). All of them are environment variables, so they work the same on today's Cloudflare Workers and on the client's own server later. Every one is off or unchanged until it is set, so nothing changes for an install that sets none of them.

They are aimed at NIST SP 800-171 / CMMC Level 2: session lock and termination (3.1.10, 3.1.11), the system use notice (3.1.9), audit records that name the real source address (3.3.1), protecting CUI at rest in backups (3.8.9, 3.13.16) and limiting outside services (3.1.20). As with auth.md, this is the application's part of the work, not a full assessment.

## Quick reference

| Variable | Where | Default | What it does |
| --- | --- | --- | --- |
| `CUI_MODE` | Node app and Worker | off | Turns on the CUI checks below. `1` to turn on. |
| `SESSION_IDLE_MINUTES` | Node app and Worker | off (15 in CUI mode) | Signs a session out after this many minutes without activity. In CUI mode the most is 30. |
| `LOGIN_NOTICE` | Node app and Worker | none (a CUI notice in CUI mode) | Plain text shown on the sign-in page. Line breaks become paragraphs. Up to 1,200 characters. |
| `TRUST_PROXY` | Node app only | off | Which proxy in front of the app to believe about the visitor's address. |
| `BACKUP_DIR` | Node app only | off | Folder for scheduled encrypted backups. |
| `BACKUP_KEY` | Node app only, **secret** | none | 32-byte key that encrypts each backup. Required when `BACKUP_DIR` is set. |
| `BACKUP_EVERY_HOURS` | Node app only | 24 | Hours between backups, 1 to 168. |
| `BACKUP_KEEP` | Node app only | 14 | How many backups to keep, 1 to 365. Older ones are deleted. |

## CUI mode (`CUI_MODE=1`)

Turn this on before the first piece of Controlled Unclassified Information goes in. With it on:

- **The server refuses to run until it is set up for CUI.** The Node app stops at start and prints what is missing. The Worker answers every request with a 503 page that lists what is missing. Either way it names the settings and never prints their values. It checks that:
  - `MFA_ENCRYPTION_KEY` is set and is a valid 32-byte key.
  - `COOKIE_SECURE` is not `false`, and `PUBLIC_URL` is the https address.
  - `DEMO_MODE` is off.
  - On the Node app, `AUTO_SEED` is off, and `BACKUP_KEY` is valid whenever `BACKUP_DIR` is set.
- **MFA is required for everyone**, as if `REQUIRE_MFA=1` were set.
- **Every AI feature is off**, whatever `AI_ENABLED` says, because those features send record text to an outside service that is not cleared for CUI. Settings shows "AI features are off because this server runs in CUI mode."
- **Idle sign-out is on**, 15 minutes unless `SESSION_IDLE_MINUTES` says otherwise, and never more than 30.
- **The sign-in page shows a system use notice.** The default says the system may hold CUI, that use is for authorized purposes only, and that activity is logged and may be monitored. Set `LOGIN_NOTICE` to use your own wording. **Confirm the wording with your assessor or contracting officer** before relying on it.

On the Workers today, set it with `wrangler secret put` or in the Cloudflare dashboard, with `MFA_ENCRYPTION_KEY` as a secret and the others as plain variables.

## Idle sign-out (`SESSION_IDLE_MINUTES`)

A session that nobody uses for the set number of minutes ends. Only real use counts: typing, clicking, scrolling or touching the page. A page left open in a background tab does not keep itself signed in, because every request it makes says how long ago the person last used it, and the server only counts requests made within a minute of real use.

- **Two minutes before the limit**, the page shows "You'll be signed out in about 2 minutes without activity" with a **Stay signed in** button.
- **At the limit**, the page goes to the sign-in screen, which says the person was signed out after a period without activity. The server deletes the session at the same moment, so the old cookie cannot be reused.
- Working in one tab keeps the person's other tabs signed in too.
- Each idle sign-out is in the activity log as a sign-out, "Signed out after N minutes without activity".
- The server writes the last-activity time at most every 30 seconds per session, to keep database writes low.

The overall session limit (`SESSION_TTL_HOURS`, 12 hours by default) still applies on top of this.

## Real visitor addresses (`TRUST_PROXY`, Node app only)

The sign-in rate limit and the activity log go by the visitor's IP address. When the Node app sits behind a proxy or tunnel (cloudflared, nginx, a load balancer), every request seems to come from the proxy, so one person's wrong passwords could lock out everyone and the log would show the same address for all.

Set `TRUST_PROXY` to the proxy that sits directly in front of the app, and the app reads the visitor's address from the `X-Forwarded-For` header that proxy adds:

- `loopback` when cloudflared or nginx runs on the same machine. This is the usual choice.
- An address or range, for example `10.0.0.5` or `10.0.0.0/8`, for a proxy on another machine. Several can be listed with commas. `linklocal` and `uniquelocal` also work.
- A hop count, `1` to `5`, when the number of proxies is fixed and known.

`true` is refused on purpose: it would believe any `X-Forwarded-For`, so anyone could make up their own address and dodge the rate limit. Leave `TRUST_PROXY` unset when nothing sits in front of the app.

The Workers do not need this. They already take the address Cloudflare saw (`CF-Connecting-IP`) and ignore anything the visitor sends.

## Scheduled encrypted backups (`BACKUP_DIR`, Node app only)

With `BACKUP_DIR` set, the Node app takes a backup when it starts and then every `BACKUP_EVERY_HOURS`:

1. A consistent copy of the whole SQLite database (users, sessions and the activity log included, so it can rebuild the server).
2. Compressed with gzip, then encrypted with AES-256-GCM under `BACKUP_KEY`. The file can't be read, or changed without notice, without the key.
3. Written as `phasewick-backup-YYYYMMDDTHHMMSSZ.sqlite.gz.enc`, readable only by the app's own user (mode 600). The unencrypted copy is deleted straight away, even when a step fails.
4. Only the newest `BACKUP_KEEP` files are kept.

The log records each file name and size, or why a backup failed. It never records the key.

Make a key and keep it somewhere other than the backups, because a backup is useless without it:

```
openssl rand -base64 32
```

If `BACKUP_DIR` is set without a valid `BACKUP_KEY`, the app refuses to start rather than write backups in the clear.

**Copy the backups off the server.** A backup folder on the same disk does not survive the disk. Point `BACKUP_DIR` at a mounted network share, or copy the folder elsewhere on a schedule. The files are already encrypted, so they can go to ordinary storage.

### Restoring a backup

```
cd app
BACKUP_KEY=... npm run backup:decrypt -- /path/to/phasewick-backup-20270102T030000Z.sqlite.gz.enc /path/to/restored.sqlite
```

It refuses to overwrite an existing file and writes the result readable only by you. Stop the app, put the restored file where `DB_FILE` points, and start the app again. A wrong key or a damaged file gives "Could not decrypt the backup" and writes nothing.

### On the Workers

The Workers keep their data in Cloudflare Durable Object storage, which has Cloudflare's own point-in-time recovery for the last 30 days. There is no offsite copy yet. The **Download backup (JSON)** button in Settings still works on both. An encrypted offsite copy for the Workers (for example to R2) is a later step.

## CI

`.github/workflows/ci.yml` runs the typecheck and the full test suite for both `app/` and `worker/` on every pull request and every push to `main`. It needs no secrets.
