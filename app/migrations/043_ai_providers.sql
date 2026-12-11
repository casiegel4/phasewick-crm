-- 042: Settings > AI models (Admin only). Which provider and model each AI tier uses, and the API keys an Admin pasted.
-- Additive only. Both tables are left out of backups entirely (SKIP_TABLES in backup.ts): keys are secrets, and the
-- model choice is server setup, not CRM data. With no rows here every call uses the env settings, exactly as before.

CREATE TABLE IF NOT EXISTS ai_provider_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  -- NULL provider/model: that tier uses the server default (AI_MODEL / AI_PRO_MODEL on Anthropic).
  base_provider   TEXT CHECK (base_provider IN ('anthropic', 'openrouter')),
  base_model      TEXT,
  base_price_in   REAL,
  base_price_out  REAL,
  pro_provider    TEXT CHECK (pro_provider IN ('anthropic', 'openrouter')),
  pro_model       TEXT,
  pro_price_in    REAL,
  pro_price_out   REAL,
  -- OpenRouter only: route to providers that keep no prompts and don't train on them. On unless an Admin turns it off.
  openrouter_zdr  INTEGER NOT NULL DEFAULT 1,
  updated_at      TEXT,
  updated_by      TEXT
);

-- One API key per provider, sealed with AES-256-GCM (secret-box.ts). Only the last four characters are ever shown.
CREATE TABLE IF NOT EXISTS ai_provider_keys (
  provider    TEXT PRIMARY KEY CHECK (provider IN ('anthropic', 'openrouter')),
  sealed      TEXT NOT NULL,
  hint        TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT
);
