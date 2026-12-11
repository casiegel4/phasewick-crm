/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Same algorithm as app/src/db.ts migrate(), reading the migrations embedded at build time.
import type { DB } from "../../app/src/db.js";
import { MIGRATIONS } from "./generated/migrations.js";

export function migrate(db: DB, migrations: [string, string][] = MIGRATIONS): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set(db.prepare("SELECT version FROM schema_migrations").all().map((r: any) => r.version as string));
  const applied: string[] = [];
  for (const [f, sql] of [...migrations].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (done.has(f)) continue;
    db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(f, new Date().toISOString());
    })();
    applied.push(f);
  }
  return applied;
}
