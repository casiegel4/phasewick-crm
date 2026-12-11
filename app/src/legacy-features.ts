// LEGACY_FEATURES parsing, kept free of node:path / import.meta so the Worker can import it.
// Comma-separated tokens, trimmed + lower-cased. Token `all` expands to every known token.
// Unset / empty => [] (current main). Default-off for every token.

export const LEGACY_TOKENS = [
  "nav-pin",
  "inline-privacy",
  "settings-nav",
  "chat-copy",
  "chat-topbar",
  "chat-send",
  "chat-sources",
  "chat-bubbles",
  "chat-account-menu",
  "respond-legacy",
  "saved-search-label",
  "import-help",
  "value-label",
  "activity-defaults",
  "dash-customize",
  "settings-tabs",
  "list-inline",
  "pursuit-single-form",
  "client-tabs",
  "fu-tiles",
  "search-blurb",
] as const;

export type LegacyToken = (typeof LEGACY_TOKENS)[number];

const KNOWN = new Set<string>(LEGACY_TOKENS);

/** Parse LEGACY_FEATURES. `all` expands to every known token; unknown / dirty tokens are dropped. */
export function legacyList(raw: string | undefined | null): string[] {
  const parts = String(raw ?? "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) return [];
  if (parts.includes("all")) return [...LEGACY_TOKENS];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    if (!KNOWN.has(p) || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** True when `token` is enabled in a raw env string or an already-parsed list. */
export function legacyOn(listOrRaw: string | string[] | undefined | null, token: string): boolean {
  const tok = String(token || "").trim().toLowerCase();
  if (!tok) return false;
  const list = Array.isArray(listOrRaw) ? listOrRaw : legacyList(listOrRaw);
  return list.includes(tok);
}

/** Body class names + data-legacy value for page HTML. Empty when no known tokens. */
export function legacyBodyAttrs(features: string[]): { classes: string[]; dataLegacy: string } {
  const list = (features || [])
    .map(t => String(t).trim().toLowerCase())
    .filter(t => KNOWN.has(t));
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const t of list) {
    if (seen.has(t)) continue;
    seen.add(t);
    deduped.push(t);
  }
  return {
    classes: deduped.map(t => `legacy-${t}`),
    dataLegacy: deduped.join(" "),
  };
}

/** Whether a token is one of the known R1 tokens (docs / tests). */
export function isKnownLegacyToken(token: string): boolean {
  return KNOWN.has(String(token || "").trim().toLowerCase());
}
