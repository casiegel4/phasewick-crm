import type { DB } from "./db.js";

export type Action = "create" | "edit" | "delete" | "import" | "import_undo" | "export" | "login" | "logout" | "failed_login" | "lockout" | "user_create" | "user_edit" | "status" | "profile_edit" | "company_knowledge_edit" | "ai_score" | "ai_assist" | "ai_draft" | "permission_edit" | "backup_export" | "backup_restore" | "field_create" | "field_edit" | "field_archive" | "field_restore" | "password_change" | "mfa_enroll" | "mfa_disable" | "mfa_reset" | "mfa_recovery_used" | "mfa_recovery_regen" | "sso_link" | "sso_provision" | "security_edit" | "owner_set" | "touchpoint" | "setting_edit" | "sam_sync";

export interface Actor { id: number | null; email: string; ip?: string }

/** Every user sees only the activity they performed themselves; only the account owner (users.is_owner) sees everyone's. Role plays no part. */
export const seesAllActivity = (u: { isOwner?: boolean }) => u.isOwner === true;

/**
 * The WHERE condition limiting activity_log to the rows `u` may read. Every query that reads activity_log for a user
 * goes through this, so no query parameter can widen it.
 */
export const activityScope = (u: { id: number; isOwner?: boolean }): { sql: string; args: unknown[] } =>
  seesAllActivity(u) ? { sql: "1 = 1", args: [] } : { sql: "user_id = ?", args: [u.id] };

export function logActivity(db: DB, actor: Actor, action: Action, entity: string, entityId: string, summary: string, changes: unknown = {}) {
  db.prepare(`INSERT INTO activity_log (user_id, user_email, action, entity, entity_id, summary, changes, ip)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(actor.id, actor.email, action, entity, entityId, summary, JSON.stringify(changes ?? {}), actor.ip || "");
}

/** Field-level diff for the "what changed" column. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>, fields: string[]) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const f of fields) {
    if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) out[f] = { from: before[f], to: after[f] };
  }
  return out;
}
