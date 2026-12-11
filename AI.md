# AI help

What is built today. AI help is optional and off until the server has a key for its provider. Without one the app works as before, the AI controls say so, and Ask AI says AI isn't set up.

## Who can use it
Admins and Editors for all AI routes. Ask AI (`POST /api/ai/ask`) also allows Managers (matching what they can see in the UI); Members and Viewers get 403 on every AI route.

## Connection (`app/src/ai.ts`)
- One provider and one model per site, fixed by environment settings. There is no model picker, provider switcher or per-feature model in the app, and the UI never names a model.
- `AI_PROVIDER`: `anthropic` (default, Anthropic Messages API) or `openrouter` (OpenRouter's chat-completions API, sent only to providers that keep no prompts: `provider: { zdr: true, data_collection: "deny" }`).
- `AI_MODEL`: the model every AI feature uses. Default `claude-haiku-5-5` (`anthropic/claude-haiku-5-5` on OpenRouter).
- Key: `ANTHROPIC_API_KEY`, or `OPENROUTER_API_KEY` when `AI_PROVIDER=openrouter` (a secret; read only at call time, never stored, logged or returned).
- One guarded call path, no tools, timeout and token limit per call. Models that support it (Sonnet 5.5 and up) opt into Anthropic's server-side refusal fallbacks; Haiku 5.5 calls never send it.
- Usage ledger in the `ai_usage` table (who, feature, model, tokens, status). A per-user per-minute limit and a daily cap apply.
- `GET /api/ai/status` (any signed-in user) and `GET /api/ai/usage` (Admin only).
- Other settings: `AI_ENABLED`, `AI_DAILY_CAP`, `AI_RATE_PER_MINUTE`, `AI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS`, `AI_MAX_TOKENS`, `AI_PRICE_IN_PER_MTOK`, `AI_PRICE_OUT_PER_MTOK`, and `ANTHROPIC_BASE_URL` / `OPENROUTER_BASE_URL` (local test stubs only).
- The old Settings > AI models tables (`ai_provider_settings`, `ai_provider_keys`, migration 043) stay in the database unused and are still left out of backups.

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
Optional in-app assistant gated behind `AI_ASSISTANT_ENABLED` (off by default; routes return 404 and `/api/bootstrap` and `/api/ai/status` stay unchanged when off). When enabled, Admins, Editors and Managers see a small "Ask AI" box at the end of the right column on pursuit, partner and contact pages and at the bottom of each client page, plus an "Ask AI" button in the top bar that opens the same box for the whole visible pipeline. The box is one text field and an Ask button, and shows one plain-text answer with short numbered links to the records it used. Each question stands alone: there are no saved chats, no history, no memory and no model picker, and clearing the field clears the answer.

`POST /api/ai/ask` with `{ question, context? }`:
- Admin, Editor and Manager only via `assistantRoleOk` (Member and Viewer get 403; other AI features still use `aiRoleOk` for Admin and Editor only); 503 with the standard off message when AI is off.
- `question` is trimmed and stripped of control characters (1..2000 characters). Any `history` field is ignored, so every question is answered on its own.
- `context` is `{ type: "pursuit" | "partner" | "contact" | "client" | "pipeline", id? }` (defaults to `"pipeline"`). A client context includes its pursuits (with short notes), open follow-ups and deadlines, contacts, and its ready files with short excerpts of their extracted text. All context data is built server-side strictly from records the caller can see (`canSeePursuit` / `canSeeClient`; invisible or missing records return 404; `client` context requires `CLIENTS_ENABLED`).
- Serialized CRM data is wrapped in a fresh `<crm_data id="NONCE"> ... </crm_data>` block. Before tag stripping, all record and question text is NFKC-normalized and stripped of control, Unicode format (`Cf`) and invisible separator characters; `crm_data` tags and confusable `<...crm` lookalikes (Cyrillic/Greek) are neutralized, and all `<`/`>` in untrusted record text are replaced with `‹`/`›`. The prompt is cut to `AI_MAX_INPUT_CHARS` (`truncated: true` when cut).
- Reuses `callClaude` with feature `"assistant"` (same per-user rate limit, daily cap and `ai_usage` ledger). Neither the question nor the answer is stored (`ai_usage.result` remains empty).
- Each record in the data is tagged `[S1]`, `[S2]`, ... and the model is asked to cite the tags it used. The reply keeps only tags that exist, renumbers them `[1]`, `[2]`, ... in order, and lists those records (at most 8) as `sources`.
- Replies with `{ answer, sources: [{ n, type, id, label, clientId? }], model, truncated, contextLabel }`. When AI is allowed but no key is set, it answers 503 with `code: "ai_not_set_up"` and the box shows that message instead of an error.

## Audit trail
When a pursuit is created with the `aiFillId` from a fill, and that fill is the user's own, successful, under 24 hours old and not yet used, an `ai_assist` entry is written to the activity log in the same transaction. It records the model, which fields were kept and which were edited, and who saved it. A bad, foreign or reused `aiFillId` is ignored and the pursuit still saves. In the log it shows as an "AI-assisted" tag.

## Where it runs
`registerAiRoutes` is shared, so both the Node app (`app/`) and the Cloudflare Worker (`worker/`) serve the same routes.

## Tests
`app/test/ai-core.test.ts`, `app/test/ai-notice.test.ts` and the mirrored files in `worker/test/`. All use a mocked `fetch` and a placeholder key; no network is used.
