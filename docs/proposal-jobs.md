# Pro proposal draft jobs (FOR-27b)

When `PROPOSAL_PRO_ENABLED` is on, a full proposal draft is generated **section by section** (eight H2 sections, each with automatic continuations on Haiku `max_tokens` stops). That can take many model calls—too long for one browser request on Cloudflare Workers.

## Design

- **`async: true`** on `POST .../ai-draft` (style `"pro"`), `POST /api/chats/draft-proposal`, or `POST /api/chats/:id/draft-proposal` answers **202** with a `jobId` immediately and runs the draft in the background.
- The background promise is registered with the Durable Object’s `ctx.waitUntil` through the existing `buildApp({ waitUntil })` hook (`worker/src/index.ts`). On Node (or when no hook is given) it is a floating promise.
- Progress is written to `proposal_draft_jobs` (migration `041_proposal_jobs.sql`) after **every** model call; the section body is saved after **every** finished section. The client polls `GET /api/proposal-jobs/:id` (owner-only; Admin/Editor). While a job is `running`, `step` is the **1-based section currently being written** (so the UI can show “Writing section N of 8”); on `done` / `partial` / `failed`, `step` is the number of finished sections.
- One running job per user at a time (`409`), enforced by a partial unique index on `(user_id) WHERE status = 'running'` so concurrent starts cannot bypass the check. A job still `running` whose `updated_at` is older than 150 seconds is reported as `partial` (or `failed` when nothing was written) lazily on read—no cron; missing sections are derived from the saved proposal body.
- **Call budget (hard ceiling):** at most `PRO_MAX_CALLS_PER_RUN` = 8 × (1 + 3 continuations) × 2 (one timeout retry per attempt) = **64** counted model calls per run. Continuations stop after 3 per section, and a continuation that adds no text stops early. Every attempt (including retries) goes through the AI runtime and counts toward the daily cap.
- Without `async`, the same sectioned generator runs synchronously and returns the previous response shape (plus optional `complete` / `missing`).
- Chat Home also starts a job when an Admin/Editor asks to draft a proposal in natural language and exactly one editable pursuit matches.

Backups export `proposal_draft_jobs` like chats / AI memories; restore never touches it.
