# Integrations: SAM.gov, GovWin, and contracts

Phasewick has two outside connections, **SAM.gov** and **GovWin**. Both stay fully off until an Admin adds their keys on the server. They work the same in the Node app (`app/`) and the Cloudflare Worker (`worker/`), and both appear under **Settings > Integrations**, which only Admins can see. This page also covers **contracts and task orders**, which need no setup.

Never put a key in the repo, a `.env` file you commit, a chat or a ticket. Keys go only into the server's secret store (Cloudflare secrets, Render's dashboard, or the shell on IQ Sig's own server).

## SAM.gov opportunities feed

### What it does

- An Admin saves one or more **searches**: NAICS codes, a SAM.gov set-aside, title keywords, and "posted within the last N days" (1 to 365). A search can be paused.
- A **sync** asks SAM.gov's public Opportunities API (`https://api.sam.gov/opportunities/v2/search`) for notices matching each active search. It sends one request per NAICS code, or one request if the search has no NAICS codes.
- Each notice the app has not seen before becomes a **new pursuit** in the Identified stage. It is marked with source `SAM.gov`, the notice id, and a link to the notice on sam.gov. Title, agency, solicitation number, NAICS, notice type, set-aside and response date are filled in, and the notes say where it came from. Imported pursuits are scored like any other pursuit.
- **Dedupe is by notice id.** A notice that was imported before is skipped, even if its pursuit was deleted later. Deleting the pursuit does not bring the notice back on the next sync.
- Every sync, every imported pursuit, and every saved-search change is written to the **activity log** (action "SAM.gov sync", area "SAM.gov syncs") under the Admin who did it. As with all activity, each person sees only their own entries and the account owner sees everyone's (see "Activity visibility" in [app/README.md](../app/README.md)). The Integrations card's last sync is likewise the caller's own, or anyone's for the owner.
- Syncs run **once a day** and when an Admin presses **Sync now** on Settings > Integrations.

### Turning it on

1. Get a SAM.gov API key. The key belongs to IQ Sig's own SAM.gov account. Sign in at [sam.gov](https://sam.gov), open your profile (Account Details), and request a public API key. SAM.gov shows it once, so copy it straight into the secret store.
2. Set it as `SAM_GOV_API_KEY`:
   - **Cloudflare Worker:** `cd worker && npx wrangler secret put SAM_GOV_API_KEY` (paste the key at the prompt). For `wrangler dev`, put it in the git-ignored `worker/.dev.vars`.
   - **Node app / Docker:** set `SAM_GOV_API_KEY` in the server's environment (for example the systemd unit, the Docker secret, or Render's dashboard with "sync: false"). Restart the app.
3. Open **Settings > Integrations**. The SAM.gov card now says **Connected**. Add a saved search, then press **Sync now** once to check it.

To turn it off again, delete the secret (`wrangler secret delete SAM_GOV_API_KEY`, or remove the variable and restart).

### Rate limits

A SAM.gov key for an account with no entity role allows **10 requests a day**. With the defaults, one sync makes at most 5 requests (`SAM_MAX_REQUESTS`). That leaves room for the daily run plus one or two manual syncs. Requests past the limit are skipped and reported ("N requests left for the next sync"). If SAM.gov answers that the limit is reached, the sync reports "SAM.gov's request limit for this key was reached" and imports nothing from that request.

Keep the number of active searches times NAICS codes small. For example, two searches with two NAICS codes each is 4 requests.

### Settings

| Variable | Needed | Default | What it does |
|---|---|---|---|
| `SAM_GOV_API_KEY` | Yes (secret) | none | Turns the feed on. Without it, nothing calls SAM.gov. |
| `SAM_MAX_REQUESTS` | No | `5` | Most requests one sync makes (1 to 50). |
| `SAM_PAGE_SIZE` | No | `100` | Notices asked for per request (1 to 1000). If SAM.gov has more, the result says so; narrow the search or shorten "posted within". |
| `SAM_TIMEOUT_MS` | No | `20000` | Time limit per request. |
| `SAM_SYNC_HOUR_UTC` | No | `11` | Node app only: hour (UTC) of the daily pull, or `off`. The Worker uses its cron trigger instead. |
| `SAM_GOV_BASE_URL` | No | `https://api.sam.gov` | Only for pointing local tests at a stand-in. Plain `http` is accepted only for localhost. |

### Schedule

- **Worker:** `worker/wrangler.jsonc` has a cron trigger, `"triggers": { "crons": ["0 11 * * *"] }` (11:00 UTC, early morning US Eastern). The same trigger runs every scheduled job through one call, `CrmDO.runScheduled()`. That call first runs the agreement expiry follow-ups, then the SAM.gov sync, and a failure in one job does not stop the other. When `SAM_GOV_API_KEY` is not set, only the expiry sweep runs and nothing leaves the Worker. With the key, it also runs one sync inside the Durable Object. In the activity log, the person shown is "SAM.gov scheduled sync". A scheduled sync is not any user's action, so only the account owner sees its entries, the sync and each import, in the activity log. The imported pursuits themselves are records like any other. Cron triggers are part of the Workers free plan.
- **Node app:** when the key is set, the app runs the same pull once a day at `SAM_SYNC_HOUR_UTC`. A restart resets the timer, and nothing catches up on missed days. It is started by `startScheduledJobs` (`app/src/schedule.ts`), the same call that starts the agreement expiry timer.

### How the key is protected

- The key is read only from `SAM_GOV_API_KEY` at the moment of a request. It is never saved in the database, a backup, a log line, an error message or an API response.
- It goes only into the outgoing request to SAM.gov, as the `api_key` query parameter that SAM.gov's API requires.
- SAM.gov's reply echoes the request URL, key included, in its `links` field. The app reads only the notice fields it needs, and replaces the key with `[redacted]` in any text from SAM.gov before using it.
- Failed requests are reported by code only (`key_rejected`, `rate_limited`, `timeout`, `network`, `bad_reply`, `http_<status>`), never with SAM.gov's message or the URL.
- `GET /api/integrations` reports only whether a key is set.

### When it is off

Without the key, the SAM.gov card reads **Not connected – add key** and every SAM.gov control is disabled. Every SAM.gov endpoint answers `409` with `code: "not_configured"` and makes no outside call:

- `GET /api/integrations/sam/searches`, `POST /api/integrations/sam/searches`, `PUT` and `DELETE /api/integrations/sam/searches/:id`
- `POST /api/integrations/sam/sync`

All of these are Admin-only: other roles get `403` (Viewers get `403` on every write anyway), and signed-out requests get `401`. `GET /api/integrations` is Admin-only too and works with or without keys.

### Mapping from SAM.gov to a pursuit

| Pursuit field | From the SAM.gov notice |
|---|---|
| Title | `title` |
| Agency | first two parts of `fullParentPathName` (department / sub-tier) |
| Solicitation | `solicitationNumber` |
| NAICS | `naicsCode` (six digits only) |
| Notice type | Sources Sought → Sources Sought, Presolicitation → Draft RFP, Solicitation and Combined Synopsis/Solicitation → RFP, Special Notice → RFI; other types are left empty and named in the notes |
| Set-aside | SAM.gov code to the match-score set-aside: SBA/SBP → Small Business, 8A/8AN → 8(a), HZC/HZS → HUBZone, SDVOSBC/SDVOSBS → SDVOSB, WOSB/WOSBSS/EDWOSB/EDWOSBSS → WOSB, VSA/VSS → VOSB; none → empty |
| Due | date part of `responseDeadLine` |
| Source, link | `SAM.gov`, `https://sam.gov/opp/<noticeId>/view` |

## GovWin IQ

GovWin IQ is a paid Deltek subscription, so for now this is only a placeholder. **No GovWin calls are made, with or without keys.**

- `app/src/govwin.ts` holds the adapter's shape (`createGovwinAdapter`). It is given no network access, and every method refuses until a real adapter is built.
- Settings it will read (all secrets): `GOVWIN_CLIENT_ID`, `GOVWIN_CLIENT_SECRET`, `GOVWIN_USERNAME`, `GOVWIN_PASSWORD`. Deltek's API uses OAuth client credentials plus a GovWin user.
- Without them, the GovWin card reads **Not connected**, lists which setting names are missing (never values), and **Test connection** is disabled. `POST /api/integrations/govwin/test` answers `409 not_configured`.
- With all four set, the card reads **Keys found – not built yet** and the test endpoint answers `501 not_built`.

## Contracts and task orders

Contracts are records under a pursuit, a partner, or both. They appear in a **Contracts and task orders** card on each pursuit and partner page. No setup is needed.

- **Contract fields:** contract number (required), vehicle, value (USD), period of performance start and end, status (Pending award, Active, Option period, Completed, Terminated), and notes.
- **Task orders** belong to one contract: number (required), title, value, start and end dates.
- **Who can do what:** the same rules as other records. Admins, Managers and Editors can add, edit and delete any contract. Members add contracts and change only the ones they added. Viewers can read but get `403` on every write. A task order is part of its contract, so adding, editing or deleting one needs edit rights on the contract.
- **Activity log:** every add, edit and delete of a contract or task order is logged (areas "Contracts" and "Task orders") under the person who did it, who sees it with the account owner and nobody else.
- **Deleting a parent:** deleting a pursuit or partner deletes the contracts linked only to it (with their task orders, logged). Contracts also linked to the other record keep that link.
- **Backups:** `contracts` and `task_orders` (and the saved SAM.gov searches and imported notice ids) are in the backup file and are restored with it. A restore checks statuses, amounts, dates and ids before anything is written.

API: `GET/POST /api/contracts` (filter with `?pursuit=` or `?partner=`), `GET/PUT/DELETE /api/contracts/:id`, `POST /api/contracts/:id/task-orders`, `PUT/DELETE /api/contracts/:id/task-orders/:orderId`. `/api/bootstrap` includes `contracts`.

## Database

Migration `014_contracts_integrations.sql` (independent of 009-013, safe in any merge order) is additive only. It adds the `contracts`, `task_orders`, `sam_searches` and `sam_notices` tables, plus `source`, `source_id` and `source_url` columns on `pursuits` with empty defaults. Both runtimes apply the same file; the Worker embeds it at build time. Take a backup before the first deploy that includes it.

## Tests

`app/test/contracts.test.ts`, `sam-integration.test.ts` and `integrations-ui.test.ts`, with the same files in `worker/test/`. `worker/test/sam-cron.test.ts` drives the Worker's `scheduled()` handler on fake Durable Object storage. Every SAM.gov reply in the tests is a mocked, fictional stand-in: `fetch` is replaced in every test, and no test reaches the network or reads a real key.
