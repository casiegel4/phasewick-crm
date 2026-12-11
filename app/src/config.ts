import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface Config {
  host: string;
  port: number;
  dbFile: string;
  cookieSecure: boolean;
  sessionTtlHours: number;
  loginRateLimit: number;
  loginRateWindowMs: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
  logLevel: string;
  appName: string;
  demoMode: boolean;
  /** Sample-data badge, fictional-data notes and form intros. Shown unless DEMO_MODE is exactly "0" (real data), so
   *  an instance with DEMO_MODE unset keeps them exactly as before. Independent of demoMode (DEMO_MODE === "1"). */
  sampleNotices: boolean;
  /** Absolute origin such as https://crm.example.com, used for link-preview URLs. Empty means relative URLs. */
  publicUrl: string;
  /** When true, MFA is required for every password sign-in (same effect as settings.require_mfa=1; cannot be turned off in the UI). */
  requireMfa: boolean;
  /** When true, passwords also need an uppercase letter, a lowercase letter, and a digit (still min 12). */
  strictPasswords: boolean;
  /** When true, enables Clients, per-client pipelines, board ordering, and per-user layouts (CLIENTS_ENABLED). */
  clientsEnabled: boolean;
  /** When true (and clientsEnabled), enables per-client file/folder storage (CLIENT_FILES_ENABLED). */
  clientFilesEnabled: boolean;
  /** When true (and clientsEnabled), enables per-client financials filtering and by-client breakdown (FINANCIALS_BY_CLIENT_ENABLED). */
  financialsByClientEnabled: boolean;
  /** When false, every set-aside UI control is hidden (SET_ASIDES_ENABLED). Data, the DB column and the API are unaffected;
   *  default is on so unset behaves exactly as before this flag existed. */
  setAsidesEnabled: boolean;
  /** When true, enables the in-app Ask AI assistant drawer and POST /api/ai/ask (AI_ASSISTANT_ENABLED). Default off. */
  aiAssistantEnabled: boolean;
  /** When true, serves the roadmap Flow view script and toggle (ROADMAP_FLOW_ENABLED). Default off; iqsig only. */
  roadmapFlowEnabled: boolean;
  /** When true, enables the LinkedIn Connections.csv import (new "LinkedIn connections" kind on the Import page,
   *  plus contacts.linkedinUrl / connectedOn on the contacts API and record page) (LINKEDIN_IMPORT_ENABLED).
   *  Default off; iqsig only. The underlying DB columns exist either way (additive migration); this flag only
   *  controls whether the kind, the fields and the UI are exposed. */
  linkedinImportEnabled: boolean;
  /** When true, sends a branded welcome email (starting password, user guide attached) when an Admin creates a
   *  user through POST /api/users (WELCOME_EMAIL_ENABLED). Default off. Implies forcePasswordChangeOnCreate. */
  welcomeEmailEnabled: boolean;
  /** When true, a user created through POST /api/users gets must_change_password=1 (FORCE_PASSWORD_CHANGE_ON_CREATE).
   *  Default off. welcomeEmailEnabled forces this regardless of this flag, since the email promises a forced change. */
  forcePasswordChangeOnCreate: boolean;
  /** From address for the welcome email (WELCOME_EMAIL_FROM); falls back to "welcome@crmpicks.org" when unset or not a valid email address. */
  welcomeEmailFrom: string;
  /** Optional reply-to address for the welcome email (WELCOME_EMAIL_REPLY_TO); "" when unset or not a valid email
   *  address, which also changes the email's help line wording. */
  welcomeEmailReplyTo: string;
  /** When true, the sign-in page offers "Forgot password?" and emails a one-time reset link (PASSWORD_RESET_ENABLED).
   *  Default off. Also needs a mail sender (the Worker's send_email binding, EMAIL); without one it stays hidden. */
  passwordResetEnabled: boolean;
  /** When true, each person gets one morning email listing their own follow-ups that are overdue or due today
   *  (FOLLOWUP_EMAILS_ENABLED). Default off. People can turn it off for themselves. Needs a mail sender as above. */
  followupEmailsEnabled: boolean;
  /** From address for password reset and follow-up reminder emails (NOTIFY_EMAIL_FROM); falls back to
   *  welcomeEmailFrom when unset or not a valid email address. Must be on a domain set up for Email Sending. */
  notifyEmailFrom: string;
  /** When true, enables the Chat Home AI chat threads (chats/chat_messages, client file text extraction, and
   *  POST/GET /api/chats* routes) (CHAT_HOME_ENABLED). Default off. */
  chatHomeEnabled: boolean;
  /** IANA time zone for AI "Current date and time" lines (AI_TIME_ZONE). Default America/New_York; invalid values fall back. */
  aiTimeZone: string;
  /** When true, enables per-user AI memory routes and prompt injection/extraction (AI_MEMORY_ENABLED). Default off. */
  aiMemoryEnabled: boolean;
  /** When true (and aiMemoryEnabled), auto-extract memories after Chat Home answers (AI_MEMORY_AUTO_EXTRACT).
   *  Default on when the env is unset; set to "0" to keep manual remember only. */
  aiMemoryAutoExtract: boolean;
  /** When true, enables the narrative company profile editor/API (COMPANY_PROFILE_ENABLED). Default off. */
  companyProfileEnabled: boolean;
  /** When true, enables high-end sectioned proposal drafts (PROPOSAL_PRO_ENABLED). Default off. */
  proposalProEnabled: boolean;
  /** Per-call output token budget for pro proposal drafts (PROPOSAL_PRO_MAX_TOKENS). Default 4000, clamped 1000..8000. */
  proposalProMaxTokens: number;
  /** Optional #49 legacy UI restores (LEGACY_FEATURES). Comma tokens; `all` enables every known token. Default [] = current main. */
  legacyFeatures: string[];
  /** Locked QA/test account emails (QA_ACCOUNT_EMAILS). Comma-separated, trimmed + lower-cased. Default [] = no locks. */
  qaAccountEmails: string[];
  /** Sign-in lockdown (LOCKDOWN_ALLOW_EMAILS). Comma-separated, trimmed + lower-cased. Default [] = off, every active user can sign in. */
  lockdownAllowEmails: string[];
  /** CUI_MODE=1: the server refuses to start without the settings CUI needs, AI stays off and MFA is required. See hardening.ts. */
  cuiMode: boolean;
  /** Minutes without activity before a session ends (SESSION_IDLE_MINUTES). 0 is off; CUI mode makes it 15 by default and at most 30. */
  sessionIdleMinutes: number;
  /** Plain-text notice on the sign-in page (LOGIN_NOTICE). CUI mode shows a default CUI notice when it is unset. */
  loginNotice: string;
  /** Fastify trustProxy (TRUST_PROXY): false, a hop count, or a list of trusted proxy addresses. Node app only; the Worker uses Cloudflare's address. */
  trustProxy: false | number | string;
}

export const DEFAULT_APP_NAME = "Phasewick";
import { DEFAULT_AI_TIME_ZONE, resolveAiTimeZone } from "./time-context.js";
import { legacyList } from "./legacy-features.js";
import { parseLockdownAllowEmails, parseQaAccountEmails } from "./qa-accounts.js";
import { parseHardening, parseTrustProxy } from "./hardening.js";
export { DEFAULT_AI_TIME_ZONE } from "./time-context.js";
export { legacyList, legacyOn, LEGACY_TOKENS, legacyBodyAttrs, type LegacyToken } from "./legacy-features.js";
export { parseQaAccountEmails, isQaAccount, QA_RESET_MSG, QA_DEACTIVATE_MSG, QA_PASSWORD_MSG } from "./qa-accounts.js";

const origin = (v: string | undefined) => {
  try {
    const u = new URL(String(v || "").trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
  } catch { return ""; }
};

const num = (v: string | undefined, dflt: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : dflt;
};

/** Integer env value clamped to [min, max]; unset, blank or non-numeric falls back to `dflt`. */
const clampInt = (v: string | undefined, dflt: number, min: number, max: number) => {
  const t = String(v ?? "").trim();
  const n = Number(t);
  return t !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt;
};

const flag = (v: string | undefined) => /^(1|true|yes|on)$/i.test(String(v || "").trim());
/** Same shape as flag(), but default-on: only an explicit "0"/"false"/"no"/"off" turns it off. */
const flagDefaultOn = (v: string | undefined) => !/^(0|false|no|off)$/i.test(String(v || "").trim());

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Returns the trimmed value when it looks like an email address, else the fallback. */
const emailOr = (v: string | undefined, fallback: string) => { const t = String(v || "").trim(); return EMAIL_RE.test(t) ? t : fallback; };

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const hardening = parseHardening(k => env[k]);
  return {
    host: env.HOST || "127.0.0.1",
    port: num(env.PORT, 3100),
    dbFile: env.DB_FILE || path.join(APP_ROOT, "data", "crm.sqlite"),
    // COOKIE_SECURE=true|false decides. When it is unset, cookies are Secure exactly when PUBLIC_URL is https.
    cookieSecure: env.COOKIE_SECURE === "true" || (env.COOKIE_SECURE !== "false" && origin(env.PUBLIC_URL).startsWith("https:")),
    sessionTtlHours: num(env.SESSION_TTL_HOURS, 12),
    loginRateLimit: num(env.LOGIN_RATE_LIMIT, 10),
    loginRateWindowMs: num(env.LOGIN_RATE_WINDOW_SECONDS, 60) * 1000,
    lockoutThreshold: num(env.LOCKOUT_THRESHOLD, 5),
    lockoutMinutes: num(env.LOCKOUT_MINUTES, 15),
    logLevel: env.LOG_LEVEL || "info",
    appName: (env.APP_NAME || "").trim().slice(0, 60) || DEFAULT_APP_NAME,
    demoMode: env.DEMO_MODE === "1",
    sampleNotices: String(env.DEMO_MODE ?? "").trim() !== "0",
    publicUrl: origin(env.PUBLIC_URL),
    // CUI mode always requires MFA, whatever REQUIRE_MFA says.
    requireMfa: flag(env.REQUIRE_MFA) || hardening.cuiMode,
    strictPasswords: flag(env.STRICT_PASSWORDS),
    clientsEnabled: flag(env.CLIENTS_ENABLED),
    // Effective only when CLIENTS_ENABLED is also on; raw CLIENT_FILES_ENABLED alone stays off.
    clientFilesEnabled: flag(env.CLIENTS_ENABLED) && flag(env.CLIENT_FILES_ENABLED),
    // Effective only when CLIENTS_ENABLED is also on; raw FINANCIALS_BY_CLIENT_ENABLED alone stays off.
    financialsByClientEnabled: flag(env.CLIENTS_ENABLED) && flag(env.FINANCIALS_BY_CLIENT_ENABLED),
    setAsidesEnabled: flagDefaultOn(env.SET_ASIDES_ENABLED),
    aiAssistantEnabled: flag(env.AI_ASSISTANT_ENABLED),
    roadmapFlowEnabled: flag(env.ROADMAP_FLOW_ENABLED),
    linkedinImportEnabled: flag(env.LINKEDIN_IMPORT_ENABLED),
    welcomeEmailEnabled: flag(env.WELCOME_EMAIL_ENABLED),
    forcePasswordChangeOnCreate: flag(env.FORCE_PASSWORD_CHANGE_ON_CREATE),
    welcomeEmailFrom: emailOr(env.WELCOME_EMAIL_FROM, "welcome@crmpicks.org"),
    welcomeEmailReplyTo: emailOr(env.WELCOME_EMAIL_REPLY_TO, ""),
    passwordResetEnabled: flag(env.PASSWORD_RESET_ENABLED),
    followupEmailsEnabled: flag(env.FOLLOWUP_EMAILS_ENABLED),
    notifyEmailFrom: emailOr(env.NOTIFY_EMAIL_FROM, emailOr(env.WELCOME_EMAIL_FROM, "welcome@crmpicks.org")),
    chatHomeEnabled: flag(env.CHAT_HOME_ENABLED),
    aiTimeZone: resolveAiTimeZone(env.AI_TIME_ZONE || DEFAULT_AI_TIME_ZONE),
    aiMemoryEnabled: flag(env.AI_MEMORY_ENABLED),
    // Default on unless explicitly "0"/"false"/"no"/"off" (manual remember still works when off).
    aiMemoryAutoExtract: flagDefaultOn(env.AI_MEMORY_AUTO_EXTRACT),
    companyProfileEnabled: flag(env.COMPANY_PROFILE_ENABLED),
    proposalProEnabled: flag(env.PROPOSAL_PRO_ENABLED),
    proposalProMaxTokens: clampInt(env.PROPOSAL_PRO_MAX_TOKENS, 4000, 1000, 8000),
    legacyFeatures: legacyList(env.LEGACY_FEATURES),
    qaAccountEmails: parseQaAccountEmails(env.QA_ACCOUNT_EMAILS),
    lockdownAllowEmails: parseLockdownAllowEmails(env.LOCKDOWN_ALLOW_EMAILS),
    ...hardening,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    ...overrides
  };
}
