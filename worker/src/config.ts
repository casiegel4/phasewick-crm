/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Worker version of app/src/config.ts: builds the same Config from a plain env object (no node:path, no process.env).
import type { Config } from "../../app/src/config.js";
import { DEFAULT_AI_TIME_ZONE, resolveAiTimeZone } from "../../app/src/time-context.js";
import { legacyList } from "../../app/src/legacy-features.js";
import { parseLockdownAllowEmails, parseQaAccountEmails } from "../../app/src/qa-accounts.js";
import { parseHardening } from "../../app/src/hardening.js";

export type { Config };
export { DEFAULT_AI_TIME_ZONE } from "../../app/src/time-context.js";
export { legacyList, legacyOn, LEGACY_TOKENS, legacyBodyAttrs } from "../../app/src/legacy-features.js";
export { parseQaAccountEmails, isQaAccount, QA_RESET_MSG, QA_DEACTIVATE_MSG, QA_PASSWORD_MSG } from "../../app/src/qa-accounts.js";
export type EnvVars = Record<string, unknown>;

export const DEFAULT_APP_NAME = "Phasewick";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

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

export function loadConfig(envIn: EnvVars = {}, overrides: Partial<Config> = {}): Config {
  const env = (k: string) => str(envIn[k]);
  const hardening = parseHardening(env);
  return {
    host: env("HOST") || "127.0.0.1",
    port: num(env("PORT"), 3100),
    dbFile: "durable-object",
    // The Worker is only ever served over HTTPS, so Secure cookies are the default. COOKIE_SECURE=false is the explicit off switch for http dev.
    cookieSecure: env("COOKIE_SECURE") !== "false",
    sessionTtlHours: num(env("SESSION_TTL_HOURS"), 12),
    loginRateLimit: num(env("LOGIN_RATE_LIMIT"), 10),
    loginRateWindowMs: num(env("LOGIN_RATE_WINDOW_SECONDS"), 60) * 1000,
    lockoutThreshold: num(env("LOCKOUT_THRESHOLD"), 5),
    lockoutMinutes: num(env("LOCKOUT_MINUTES"), 15),
    logLevel: env("LOG_LEVEL") || "info",
    appName: (env("APP_NAME") || "").trim().slice(0, 60) || DEFAULT_APP_NAME,
    demoMode: env("DEMO_MODE") === "1",
    sampleNotices: String(env("DEMO_MODE") ?? "").trim() !== "0",
    publicUrl: origin(env("PUBLIC_URL")),
    // CUI mode always requires MFA, whatever REQUIRE_MFA says.
    requireMfa: flag(env("REQUIRE_MFA")) || hardening.cuiMode,
    strictPasswords: flag(env("STRICT_PASSWORDS")),
    clientsEnabled: flag(env("CLIENTS_ENABLED")),
    // Effective only when CLIENTS_ENABLED is also on; raw CLIENT_FILES_ENABLED alone stays off.
    clientFilesEnabled: flag(env("CLIENTS_ENABLED")) && flag(env("CLIENT_FILES_ENABLED")),
    // Effective only when CLIENTS_ENABLED is also on; raw FINANCIALS_BY_CLIENT_ENABLED alone stays off.
    financialsByClientEnabled: flag(env("CLIENTS_ENABLED")) && flag(env("FINANCIALS_BY_CLIENT_ENABLED")),
    setAsidesEnabled: flagDefaultOn(env("SET_ASIDES_ENABLED")),
    aiAssistantEnabled: flag(env("AI_ASSISTANT_ENABLED")),
    roadmapFlowEnabled: flag(env("ROADMAP_FLOW_ENABLED")),
    linkedinImportEnabled: flag(env("LINKEDIN_IMPORT_ENABLED")),
    welcomeEmailEnabled: flag(env("WELCOME_EMAIL_ENABLED")),
    forcePasswordChangeOnCreate: flag(env("FORCE_PASSWORD_CHANGE_ON_CREATE")),
    welcomeEmailFrom: emailOr(env("WELCOME_EMAIL_FROM"), "welcome@crmpicks.org"),
    welcomeEmailReplyTo: emailOr(env("WELCOME_EMAIL_REPLY_TO"), ""),
    passwordResetEnabled: flag(env("PASSWORD_RESET_ENABLED")),
    followupEmailsEnabled: flag(env("FOLLOWUP_EMAILS_ENABLED")),
    notifyEmailFrom: emailOr(env("NOTIFY_EMAIL_FROM"), emailOr(env("WELCOME_EMAIL_FROM"), "welcome@crmpicks.org")),
    chatHomeEnabled: flag(env("CHAT_HOME_ENABLED")),
    aiTimeZone: resolveAiTimeZone(env("AI_TIME_ZONE") || DEFAULT_AI_TIME_ZONE),
    aiMemoryEnabled: flag(env("AI_MEMORY_ENABLED")),
    // Default on unless explicitly "0"/"false"/"no"/"off" (manual remember still works when off).
    aiMemoryAutoExtract: flagDefaultOn(env("AI_MEMORY_AUTO_EXTRACT")),
    companyProfileEnabled: flag(env("COMPANY_PROFILE_ENABLED")),
    proposalProEnabled: flag(env("PROPOSAL_PRO_ENABLED")),
    proposalProMaxTokens: clampInt(env("PROPOSAL_PRO_MAX_TOKENS"), 4000, 1000, 8000),
    legacyFeatures: legacyList(env("LEGACY_FEATURES")),
    qaAccountEmails: parseQaAccountEmails(env("QA_ACCOUNT_EMAILS")),
    lockdownAllowEmails: parseLockdownAllowEmails(env("LOCKDOWN_ALLOW_EMAILS")),
    ...hardening,
    // The Worker reads the visitor's address from Cloudflare (cf-connecting-ip), never from a forwarded header.
    trustProxy: false,
    ...overrides
  };
}
