# IQ Sig CRM: build plan (one page)

Draft for Cole. Everything here is free, runs on fictional data, and stays local until Cole approves. Cole owns the code until a written agreement says otherwise.

## Stack (all free and open source, nothing tied to a cloud host)
- **App:** Node.js (current LTS) with TypeScript and a small Fastify server. The current demo screens (vanilla JS) stay, and move from browser storage to the server's API, so the look doesn't change.
- **Database:** SQLite in one file, with migrations. It is easy to back up and move, and plenty for a small team. If Ray's team later wants Postgres, the data layer is written so it can switch.
- **Logins:** email and password (scrypt hashing), server-side sessions, lockout after repeated failures, and roles: Admin, Editor, Member (add records, edit their own), Viewer. Only Admin and Editor can export.
- **Activity log:** every create, edit, delete, import, export, and login is written to an append-only table with who, when, and what changed.
- **Packaging:** one Docker image plus a `docker-compose.yml`, and a plain `npm start` fallback. All settings come from environment variables, so moving it to Ray's on-prem server is copy, configure, and start. No paid services.
- **Repo:** private GitHub repo under Cole's account, with a "never commit" rule for passwords, keys, and any real data from Ray.

## Real versus mock, by phase
| Piece | Phase 1 (fictional data) | Phase 2 (Ray's data) | Phase 3 (later) |
|---|---|---|---|
| Logins, roles, activity log | Real | Real, plus Ray's rules | |
| Database, backups | Real (nightly file backup) | Real, on Ray's server | |
| Pipeline, partners, NDA and teaming status, match score | Real, scoring tuned with Ray's NAICS and set-asides | Real | |
| Respond-by queue | Real, drafts are placeholders a person reviews | Real | AI-assisted drafts |
| Follow-up reminders (e.g. 3 months since last touch) | Real, shown in the app | Real, email only if Ray gives an outgoing mail server | |
| Import (CSV) | Real, with preview and undo | Used for real | |
| Import (SAM.gov) | Built, run on saved sample responses | Live, one pull a day, using Ray's own key | |
| GovWin link | Not built | Not built | Paid Deltek product, so only if Ray buys it |
| AI drafting, first-reply handling | Not built | Not built | Phase 3 |

## Import design (preview, then undo)
1. Choose a CSV or run the daily SAM.gov pull.
2. The app maps columns, then shows a preview: new rows, duplicates it will skip, and problems it will flag. Nothing is saved yet.
3. Confirm. Every row gets the same import batch ID.
4. "Undo this import" removes exactly that batch, and the activity log records both steps.
SAM.gov is pulled **once a day** by a scheduled job, because the default limit for an account with no entity role is 10 requests a day. The key belongs to Ray's own SAM.gov account, goes in a server setting, and never goes in the repo.

## First milestone to show Cole this week
A private repo and a working local app (`docker compose up`) with login, the four roles, a SQLite database seeded with the fictional data, Partners and Pipeline reading from the server, an activity log page, and CSV import with preview and undo. No real data and no network calls.

## What Ray's team would need to provide
- The server details (operating system, who administers it, how backups are done) and where the app may be hosted.
- Which kinds of data will go in, and the security rules that apply to them. Pitch's question list covers this.
- The NAICS codes, set-asides, and contract vehicles they actually bid on, so the match score fits them.
- Who owns the SAM.gov account that will hold the API key, and the SAM.gov key itself, which they create.
- Names and roles of the first users, and a mail server only if they want email reminders.
- The written agreement on ownership and pay, before any real data goes in.
