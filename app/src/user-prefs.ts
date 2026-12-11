// Chat Home per-user prefs (theme). Gated behind CHAT_HOME_ENABLED (Config.chatHomeEnabled).
// Shared by app/src/app.ts and worker/src/app.ts. Any signed-in role (incl. Viewer) can read/update
// only their own row; never touches CRM records.
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";

const THEMES = new Set(["light", "dark", "system"]);
const DEFAULT_THEME = "dark";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export function registerUserPrefsRoutes(
  app: FastifyInstance,
  db: DB,
  { requireUser }: Helpers,
  enabled = false
) {
  if (!enabled) return;
  const pre = { preHandler: requireUser };

  app.get("/api/me/prefs", pre, async req => {
    const row = db.prepare("SELECT theme FROM user_prefs WHERE user_id = ?").get(req.user!.id) as { theme: string } | undefined;
    return { theme: row?.theme ?? DEFAULT_THEME };
  });

  app.put("/api/me/prefs", pre, async (req, reply) => {
    const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const theme = body.theme;
    if (typeof theme !== "string" || !THEMES.has(theme)) {
      return reply.code(400).send({ error: "theme must be light, dark, or system." });
    }
    db.prepare(
      `INSERT INTO user_prefs (user_id, theme, updated_at) VALUES (?, ?, ${NOW})
       ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme, updated_at = excluded.updated_at`
    ).run(req.user!.id, theme);
    return { theme };
  });
}
