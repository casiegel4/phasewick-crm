// QA_ACCOUNT_EMAILS parsing and match helper. Free of node:path / import.meta so the Worker can import it.
// Comma-separated emails, trimmed + lower-cased, duplicates dropped. Unset / empty / ",,," => [] (no locks).

export const QA_RESET_MSG = "This is a locked QA account. Its password cannot be reset.";
export const QA_DEACTIVATE_MSG = "This is a locked QA account. It cannot be deactivated.";
export const QA_PASSWORD_MSG = "This is a locked QA account. Its password cannot be changed.";

/** Parse QA_ACCOUNT_EMAILS into a deduped lower-cased list. Empty / whitespace / ",,," => []. */
export function parseQaAccountEmails(raw: string | undefined | null): string[] {
  const parts = String(raw ?? "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** True when `email` (trimmed, lower-cased) is in config.qaAccountEmails. Empty list => never. */
export function isQaAccount(config: { qaAccountEmails: readonly string[] }, email: string | null | undefined): boolean {
  const e = String(email ?? "").trim().toLowerCase();
  if (!e || !config.qaAccountEmails.length) return false;
  return config.qaAccountEmails.includes(e);
}

/** LOCKDOWN_ALLOW_EMAILS: comma-separated sign-in allow list, trimmed + lower-cased. Empty = lockdown off. */
export const parseLockdownAllowEmails = parseQaAccountEmails;

/** True only when the lockdown list is set and `email` is not on it. An empty list never blocks anyone. */
export function lockdownBlocks(config: { lockdownAllowEmails?: readonly string[] }, email: string | null | undefined): boolean {
  const list = config.lockdownAllowEmails ?? [];
  if (!list.length) return false;
  const e = String(email ?? "").trim().toLowerCase();
  return !list.some(x => String(x).trim().toLowerCase() === e);
}
