# AI help

What is built today. AI help is optional and off until there is a key: either the `ANTHROPIC_API_KEY` secret on the server, or a Claude or OpenRouter key an Admin saves in Settings > AI models. Without one the app works as before and the AI controls say so.

## Who can use it
Admins and Editors for all AI routes. Ask AI (`POST /api/ai/ask`) also allows Managers (matching what they can see in the UI); Members and Viewers get 403 on every AI route.

## Connection (`app/src/ai.ts`)
- One guarded call path to the Anthropic Messages API, no tools, timeout and token limit per call.
- Usage ledger in the `ai_usage` table (who, feature, model, tokens, status). A per-user per-minute limit and a daily cap apply.
- `GET /api/ai/status` (any signed-in user) and `GET /api/ai/usage` (Admin only).
- Settings (environment or Worker vars): `ANTHROPIC_API_KEY` (secret), `AI_MODEL` (default `claude-haiku-5-5`), `AI_ENABLED`, `AI_DAILY_CAP`, `AI_RATE_PER_MINUTE`, `AI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS`, `AI_MAX_TOKENS`, `AI_PRICE_IN_PER_MTOK`, `AI_PRICE_OUT_PER_MTOK`, `ANTHROPIC_BASE_URL`, `AI_PRO_MODEL` (default `claude-sonnet-5-5`; no feature uses it now that proposal drafting is gone), `AI_PRO_PRICE_IN_PER_MTOK` (2), `AI_PRO_PRICE_OUT_PER_MTOK` (10).
- Model split: everyday AI calls use `AI_MODEL` (Haiku 5.5). Phasewick has no AI proposal drafting, so `AI_PRO_MODEL` (Sonnet 5.5) is not used by any feature. Calls to Sonnet 5.5 or another model that supports it opt into Anthropic's server-side refusal fallbacks (`fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta header), so a declined section is retried on a fallback model instead of failing. Haiku 5.5 calls never send it. Usage records each call's model and prices it at that model's rates.

## Settings > AI models (`app/src/ai-providers.ts`)
Admins pick the AI provider and models for this site from the screen, with no redeploy. Each site keeps its own choice in its own database.
- API keys: paste a Claude (Anthropic, `sk-ant-…`) or OpenRouter (`sk-or-…`) key. The key is checked against the provider's model list before it is saved, sealed with AES-256-GCM, and never sent back to the browser (only its last 4 characters). Keys can be saved only when the server has an encryption key: `AI_KEY_ENCRYPTION_KEY`, or `MFA_ENCRYPTION_KEY` when that is unset (32 bytes, base64 or hex). Without one the page says so and refuses to save; a key is never stored unencrypted. A saved Claude key replaces `ANTHROPIC_API_KEY`.
- Models: one dropdown for everyday AI and one for long proposal drafts, filled from each provider's live model list with prices. "Server default" means the env settings (`AI_MODEL`, `AI_PRO_MODEL`). If drafts have no usable provider they follow everyday AI.
- OpenRouter calls ask for no-data-retention providers only (`provider: { zdr: true, data_collection: "deny" }`), on by default; an Admin can turn it off. With it on, a model that has no such provider returns a plain error.
- Test sends a short prompt to the chosen model and shows the reply or the error. Test calls count toward the daily cap, and the page shows today's calls against it.
- Routes (Admin only): `GET /api/ai/providers`, `GET /api/ai/providers/models?provider=`, `PUT|DELETE /api/ai/providers/keys/:provider`, `PUT /api/ai/providers`, `POST /api/ai/providers/test`. Saves and removals are in the activity log without any key text.
- Tables `ai_provider_settings` and `ai_provider_keys` (migration 043) are left out of backups, so a restore never carries keys between sites.

## Fill from notice (`app/src/ai-notice.ts`)
On the New pursuit form, an Admin or Editor can paste a notice and press "Propose values". The form fields fill in for review; nothing is saved until the person presses Save.

`POST /api/ai/fill-notice` with `{ text }`:
- At least 20 non-space characters, otherwise 400.
- Control characters are removed, and the text is cut to the input limit (`truncated: true` in the reply).
- The notice is sent as untrusted data inside a `<notice_data id="NONCE">` block with a random nonce. Any `notice_data` in the pasted text is removed first.
- The model reply must be one JSON object. Only `title, agency, solicitation, naics, type, setAside, due, notes` are read, each checked (length, six-digit NAICS, known notice type and set-aside, real due date). Anything else is ignored, and rejected fields are listed in `dropped`.
- 422 if nothing usable, 502 if the reply is not a JSON object, 503 if AI is off.
- The reply is `{ proposal, dropped, truncated, model, fillId }`. The endpoint saves no pursuit. The pasted text is never stored; only the validated proposal is kept in `ai_usage.result`.

## AI fit suggestion (`app/src/ai-score.ts`)
On a pursuit, an Admin or Editor can press Suggest. This sends the pursuit's details to Anthropic: title, agency, solicitation, NAICS, notice type, set-aside, route, vehicle, stage, priority, due date, incumbent, notes and bid reason, plus the rules-based score and its factors. The fields go inside a `<pursuit_data>` block as untrusted data. The reply must be `{ score, reason }`, which is stored beside the official score and never replaces it. The pursuit details are not stored by the AI call; only the validated score and reason are kept, in `ai_suggestions`.

## Ask AI (`app/src/ai-assistant.ts`)
Optional in-app assistant gated behind `AI_ASSISTANT_ENABLED` (off by default; routes return 404 and `/api/bootstrap` and `/api/ai/status` stay unchanged when off). When enabled, Admins, Editors and Managers see an "Ask AI" button in the top bar and on pursuit, partner, contact and client record pages that opens a right-side drawer panel.

`POST /api/ai/ask` with `{ question, context?, history? }`:
- Admin, Editor and Manager only via `assistantRoleOk` (Member and Viewer get 403; other AI features still use `aiRoleOk` for Admin and Editor only); 503 with the standard off message when AI is off.
- `question` is trimmed and stripped of control characters (1..2000 characters). `history` keeps up to 6 prior turns (each cut to 2000 characters), held only in browser memory and never stored.
- `context` is `{ type: "pursuit" | "partner" | "contact" | "client" | "pipeline", id? }` (defaults to `"pipeline"`). All context data is built server-side strictly from records the caller can see (`canSeePursuit` / `canSeeClient`; invisible or missing records return 404; `client` context requires `CLIENTS_ENABLED`).
- Serialized CRM data is wrapped in a fresh `<crm_data id="NONCE"> ... </crm_data>` block. Before tag stripping, all record, history and question text is NFKC-normalized and stripped of control, Unicode format (`Cf`) and invisible separator characters; `crm_data` tags and confusable `<...crm` lookalikes (Cyrillic/Greek) are neutralized, and all `<`/`>` in untrusted record text are replaced with `‹`/`›`. The prompt is cut to `AI_MAX_INPUT_CHARS` (`truncated: true` when cut).
- Reuses `callClaude` with feature `"assistant"` (same per-user rate limit, daily cap and `ai_usage` ledger). Neither the question nor the answer is stored (`ai_usage.result` remains empty).
- Replies with `{ answer, model, truncated, contextLabel }`.

## Audit trail
When a pursuit is created with the `aiFillId` from a fill, and that fill is the user's own, successful, under 24 hours old and not yet used, an `ai_assist` entry is written to the activity log in the same transaction. It records the model, which fields were kept and which were edited, and who saved it. A bad, foreign or reused `aiFillId` is ignored and the pursuit still saves. In the log it shows as an "AI-assisted" tag.

## Where it runs
`registerAiRoutes` is shared, so both the Node app (`app/`) and the Cloudflare Worker (`worker/`) serve the same routes.

## Tests
`app/test/ai-core.test.ts`, `app/test/ai-notice.test.ts` and the mirrored files in `worker/test/`. All use a mocked `fetch` and a placeholder key; no network is used.
