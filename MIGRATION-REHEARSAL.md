# Migration rehearsal: 006 + 007 on live-shaped data

Run on 2026-10-29 from branch `feat-custom-fields`. Nothing was deployed and no live database was touched.

## Inputs
- **Data:** a read-only snapshot of the CSV and JSON exports, kept outside the repo (partners, contacts, pursuits and users).
  They were read, not modified. Only counts are recorded here. User emails and names were replaced with placeholders
  (`rehearsal-user-N@example.com`) before loading; only role and active flag were kept.
- **Migrations:** `001`-`004` and `007_custom_fields.sql` from this branch, plus `006_followups.sql` copied from
  `origin/feat-followups` into `/tmp` only (not committed here).
- **Script:** a throwaway script in `/tmp` (not committed). It loads the exports through `records.ts`
  (`cleanInput` + `insert`, the same path the seed uses) into a fresh DB at migration 004, then applies 006 and 007.
- The export has no follow-ups, responses or activity rows. Three fictional follow-ups were added before 006 so its
  `ALTER TABLE followups` statements ran on a populated table.

## Runtimes
1. **Node app:** a better-sqlite3 file DB (WAL, foreign keys on), migrated by `app/src/db.ts` `migrate()`.
2. **Worker:** the Worker SQL shim over the fake Durable Object storage from `worker/test/node-sqlite.ts`. It refuses
   BEGIN/COMMIT and PRAGMA foreign_keys changes, as DO SQLite does. Migrated by `worker/src/migrate.ts` `migrate()`.

## Results (identical in both runtimes)

| Table | Before 006/007 | After |
|---|---|---|
| users | 2 | 2 |
| partners | 8 | 8 |
| contacts | 18 | 18 |
| pursuits | 18 | 18 |
| followups (fictional) | 3 | 3 |
| responses, activity_log, import_batches, role_permissions | 0 | 0 |
| custom_fields | (absent) | 0 |

- Applied `006_followups.sql` and `007_custom_fields.sql` with no errors, in 2 to 3 ms.
- `partners`, `contacts` and `pursuits` each gained `custom`, which is `'{}'` on every existing row. `followups` gained
  `partner`, `notes` and `owner_user`, with the defaults on every existing row. The `custom_fields` table exists.
- `PRAGMA integrity_check` returned `ok`, and `PRAGMA foreign_key_check` returned no rows.
- Running the migrations again applied nothing (idempotent).
- **The app booted on the migrated DB** in both runtimes, using a throwaway Admin added after the count check:
  - Sign-in returned 200, and `GET /api/bootstrap` returned 200 with 8 partners, 18 contacts and 18 pursuits.
  - `GET /api/export/{partners,contacts,pursuits}.csv` returned 200, with 8, 18 and 18 data lines (the same as the live
    `pre.json` probe).
  - Creating a custom field returned 201, and setting its value on a partner returned 200 and read back.
  - `GET /api/custom-fields` and `GET /api/activity` returned 200.

## Notes for the real deploy
- Both runtimes track applied migrations by file name, not by highest number. 007 can ship before 006, and 006 still
  applies later.
- The live DO has more than this export: about 13 activity rows, plus team, profile, responses and follow-ups. 006 and 007
  touch none of those tables except `followups`, which gets additive columns with constant defaults. Take a backup
  (export all three CSVs and the activity log) before deploying, as the spec's risk 2 asks.
