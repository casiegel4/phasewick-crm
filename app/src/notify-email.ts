// Emails the app sends on its own, beside the welcome email: the "Forgot password?" reset link and the morning
// follow-up reminder. Both go through the same injected Mailer as the welcome email (welcome-email.ts), so they work
// in the Node app and the Worker alike and do nothing until a mail sender is configured. Each is also behind its own
// flag (PASSWORD_RESET_ENABLED, FOLLOWUP_EMAILS_ENABLED), off by default. No node: imports here: the caller passes
// the hashing and token helpers for its runtime.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import type { DB } from "./db.js";
import type { Mailer, MailMessage } from "./welcome-email.js";
import { logActivity } from "./activity.js";
import { createLoginLimiter } from "./rate-limit.js";
import { isQaAccount } from "./qa-accounts.js";
import { localToday } from "./pipeline.js";
import { SSO_ONLY_HASH } from "./auth-flow.js";

/** A reset link works for 30 minutes and once. */
export const RESET_TTL_MS = 30 * 60 * 1000;

export type NotifyConfig = Pick<Config, "appName" | "publicUrl" | "notifyEmailFrom" | "passwordResetEnabled" | "followupEmailsEnabled" | "qaAccountEmails">;

const escapeHtml = (s: string) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** The site's app name (default Phasewick). Used only for the sender's display name. */
const senderName = (config: Pick<Config, "appName">) => String(config.appName || "Phasewick").slice(0, 60);

/** Plain, single-column email body that reads well in any mail app. `lines` are already-escaped HTML paragraphs. */
function htmlShell(title: string, lines: string[]): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head>` +
    `<body style="margin:0;padding:24px;background:#f6f6f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f1f1d;">` +
    `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e4e2dc;border-radius:10px;padding:28px;">` +
    lines.join("") + `</div></body></html>`;
}
const p = (html: string, style = "") => `<p style="margin:0 0 14px;font-size:15px;line-height:1.5;${style}">${html}</p>`;
/** Button color: Phasewick indigo. */
const BRAND_ACCENT = "#3b3fb6";
const button = (href: string, label: string, accent: string) =>
  `<p style="margin:20px 0;"><a href="${escapeHtml(href)}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:8px;">${escapeHtml(label)}</a></p>`;

// ---------- password reset ----------

export function renderPasswordResetEmail(config: Pick<Config, "appName">, name: string, link: string): { subject: string; html: string; text: string } {
  const app = senderName(config);
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const subject = `Reset your ${app} password`;
  const html = htmlShell(subject, [
    p(`Hi ${escapeHtml(first)},`),
    p(`Someone asked to reset the password for your ${escapeHtml(app)} account. If that was you, choose a new password here:`),
    button(link, "Choose a new password", BRAND_ACCENT),
    p("The link works once and expires in 30 minutes.", "color:#5f5d57;"),
    p("If you didn't ask for this, you can ignore this email. Your password stays the same.", "color:#5f5d57;")
  ]);
  const text = `Hi ${first},\n\nSomeone asked to reset the password for your ${app} account. If that was you, choose a new password here:\n\n${link}\n\n` +
    `The link works once and expires in 30 minutes.\n\nIf you didn't ask for this, you can ignore this email. Your password stays the same.\n`;
  return { subject, html, text };
}

export interface PasswordResetDeps {
  requireUser?: unknown;
  mailer?: Mailer;
  waitUntil?: (p: Promise<unknown>) => void;
  hashPassword: (pw: string) => Promise<string>;
  passwordProblem: (pw: unknown) => string | null;
  randomToken: (bytes?: number) => string;
  sha256: (s: string) => string;
  /** False for people who may not sign in with a password here (SSO required and not an Admin). Default: everyone may. */
  passwordAllowed?: (user: { role: string }) => boolean;
  now?: () => number;
}

/** True when the sign-in page should offer "Forgot password?". */
export const passwordResetAvailable = (config: NotifyConfig, mailer?: Mailer) => !!(config.passwordResetEnabled && mailer && config.publicUrl);

export function registerPasswordReset(app: FastifyInstance, db: DB, config: NotifyConfig, deps: PasswordResetDeps) {
  const now = deps.now || Date.now;
  const ipLimiter = createLoginLimiter(() => 5, () => 15 * 60 * 1000, now);
  const emailLimiter = createLoginLimiter(() => 3, () => 60 * 60 * 1000, now);
  const completeLimiter = createLoginLimiter(() => 10, () => 15 * 60 * 1000, now);
  const off = (reply: FastifyReply) => reply.code(404).send({ error: "Password reset by email is not turned on for this site. Ask an Admin to reset your password." });
  const sent = { ok: true, message: "If that email belongs to an account here, a reset link is on its way. It expires in 30 minutes." };

  app.post("/api/auth/password-reset/request", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!passwordResetAvailable(config, deps.mailer)) return off(reply);
    if (ipLimiter.hit(req.ip)) return reply.code(429).send({ error: "Too many reset requests. Wait a few minutes and try again." });
    const email = String(((req.body || {}) as any).email || "").trim().toLowerCase().slice(0, 200);
    if (!email || !email.includes("@")) return reply.code(400).send({ error: "Enter the email address you sign in with." });
    // Keyed on the address typed, whether or not an account has it, so the limit itself reveals nothing.
    if (emailLimiter.hit(email)) return sent;
    const user = db.prepare("SELECT id, email, name, role, active, password_hash FROM users WHERE lower(email) = ?").get(email) as any;
    const eligible = user && user.active && user.password_hash && user.password_hash !== SSO_ONLY_HASH
      && !isQaAccount(config, user.email) && (deps.passwordAllowed ? deps.passwordAllowed(user) : true);
    if (!eligible) return sent;
    const token = deps.randomToken(32), t = now();
    db.transaction(() => {
      // One live link per person: asking again replaces the earlier link.
      db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(user.id);
      db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(deps.sha256(token), user.id, t, t + RESET_TTL_MS);
      logActivity(db, { id: user.id, email: user.email, ip: req.ip }, "password_change", "user", String(user.id), "Asked for a password reset link by email");
    })();
    // The token rides in the fragment, so it never reaches a server log or a Referer header.
    const link = `${config.publicUrl}/login#reset=${encodeURIComponent(token)}`;
    const body = renderPasswordResetEmail(config, user.name, link);
    const message: MailMessage = { from: { email: config.notifyEmailFrom, name: senderName(config) }, to: user.email, ...body, attachments: [] };
    // Sent after the reply, so the answer takes the same time whether or not the address has an account.
    const send = deps.mailer!.send(message).catch(() => { /* the person can ask again */ });
    if (deps.waitUntil) deps.waitUntil(send);
    return sent;
  });

  app.post("/api/auth/password-reset/complete", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!passwordResetAvailable(config, deps.mailer)) return off(reply);
    if (completeLimiter.hit(req.ip)) return reply.code(429).send({ error: "Too many attempts. Wait a few minutes and try again." });
    const b = (req.body || {}) as any;
    const token = String(b.token || "").slice(0, 200);
    const expired = { error: "This reset link has expired or was already used. Ask for a new one from the sign-in page.", code: "reset_expired" };
    if (!token) return reply.code(400).send(expired);
    const hash = deps.sha256(token), t = now();
    const row = db.prepare("SELECT r.user_id, r.expires_at, r.used_at, u.email, u.active FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?").get(hash) as any;
    if (!row || row.used_at || row.expires_at <= t || !row.active) return reply.code(400).send(expired);
    const problem = deps.passwordProblem(b.newPassword);
    if (problem) return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { newPassword: problem } });
    const pwHash = await deps.hashPassword(String(b.newPassword));
    const done = db.transaction(() => {
      // Conditional, so two requests with the same link cannot both pass.
      if (db.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?").run(t, hash, t).changes === 0) return false;
      db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ?, must_change_password = 0, failed_attempts = 0, locked_until = NULL WHERE id = ?")
        .run(pwHash, new Date(t).toISOString(), row.user_id);
      // Every browser signed in as this person is signed out, and any half-finished sign-in is dropped.
      const n = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.user_id).changes;
      db.prepare("DELETE FROM auth_challenges WHERE user_id = ?").run(row.user_id);
      db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(row.user_id);
      logActivity(db, { id: row.user_id, email: row.email, ip: req.ip }, "password_change", "user", String(row.user_id),
        `Set a new password from an emailed reset link${n ? ` (signed out ${n} ${n === 1 ? "session" : "sessions"})` : ""}`, { sessionsRevoked: n });
      return true;
    })();
    if (!done) return reply.code(400).send(expired);
    reply.header("Cache-Control", "no-store");
    return { ok: true };
  });
}

// ---------- morning follow-up reminder ----------

/** Setting that records the last day the reminder went out, so a second cron tick the same day sends nothing. */
export const FOLLOWUP_EMAILS_LAST_RUN = "followup_emails_last_run";

interface DueFollowup { id: string; text: string; due: string; type: string }

export function renderFollowupEmail(config: Pick<Config, "appName" | "publicUrl">, name: string, today: string, items: DueFollowup[]): { subject: string; html: string; text: string } {
  const app = senderName(config);
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const late = items.filter(f => f.due < today).length, todayN = items.length - late;
  const parts = [late ? `${late} overdue` : "", todayN ? `${todayN} due today` : ""].filter(Boolean).join(", ");
  const subject = `${app}: ${parts}`;
  const fmt = (iso: string) => {
    const d = new Date(`${iso}T12:00:00Z`);
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  };
  const when = (f: DueFollowup) => (f.due < today ? `overdue, was due ${fmt(f.due)}` : "due today");
  const shown = items.slice(0, 25), more = items.length - shown.length;
  const link = config.publicUrl ? `${config.publicUrl}/#/followups` : "";
  const html = htmlShell(subject, [
    p(`Good morning ${escapeHtml(first)},`),
    p(`You have ${escapeHtml(parts)} in ${escapeHtml(app)}:`),
    `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:1.5;">` +
      shown.map(f => `<li style="margin-bottom:6px;"><strong>${escapeHtml(f.text)}</strong><br><span style="color:${f.due < today ? "#b3261e" : "#5f5d57"};font-size:13px;">${escapeHtml(when(f))}${f.type ? ` · ${escapeHtml(f.type)}` : ""}</span></li>`).join("") +
      `</ul>` + (more > 0 ? p(`And ${more} more.`, "color:#5f5d57;") : ""),
    link ? button(link, "Open Follow-ups", BRAND_ACCENT) : "",
    p(`You get this email on days you have something due. You can turn it off under Account in ${escapeHtml(app)}.`, "color:#5f5d57;font-size:13px;")
  ]);
  const text = `Good morning ${first},\n\nYou have ${parts} in ${app}:\n\n` +
    shown.map(f => `- ${f.text} (${when(f)}${f.type ? `, ${f.type}` : ""})`).join("\n") + (more > 0 ? `\n- And ${more} more.` : "") +
    (link ? `\n\nOpen Follow-ups: ${link}` : "") +
    `\n\nYou get this email on days you have something due. You can turn it off under Account in ${app}.\n`;
  return { subject, html, text };
}

/** Each active person with open follow-ups of their own that are overdue or due today. Legacy rows owned by a team
 *  member count for the person with the same name, as the Follow-ups page's "Mine" does. */
export function dueFollowupsByPerson(db: DB, config: Pick<Config, "qaAccountEmails">, today: string) {
  const users = db.prepare("SELECT id, email, name FROM users WHERE active = 1 AND followup_emails = 1").all() as { id: number; email: string; name: string }[];
  const team = db.prepare("SELECT id, name FROM team").all() as { id: string; name: string }[];
  const open = db.prepare("SELECT id, text, due, type, owner, owner_user FROM followups WHERE done = 0 AND due != '' AND due <= ? ORDER BY due, id").all(today) as any[];
  const out: { user: { id: number; email: string; name: string }; items: DueFollowup[] }[] = [];
  for (const u of users) {
    if (isQaAccount(config, u.email)) continue;
    const teamId = team.find(t => t.name.trim().toLowerCase() === String(u.name || "").trim().toLowerCase())?.id || "";
    const items = open.filter(f => f.owner_user === u.id || (f.owner_user == null && !!teamId && f.owner === teamId))
      .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(String(f.due)))
      .map(f => ({ id: String(f.id), text: String(f.text || "Follow-up"), due: String(f.due), type: String(f.type || "") }));
    if (items.length) out.push({ user: u, items });
  }
  return out;
}

export type FollowupEmailRun = { skipped: "off" | "no_mailer" | "already_sent" } | { sent: number; failed: number };

/** Sends today's reminders, once a day. Safe to call on every cron tick: it records the day it ran. */
export async function sendFollowupEmails(db: DB, config: NotifyConfig, mailer: Mailer | undefined, today = localToday()): Promise<FollowupEmailRun> {
  if (!config.followupEmailsEnabled) return { skipped: "off" };
  if (!mailer) return { skipped: "no_mailer" };
  // Claim the day first, so an overlapping run cannot send the same reminders twice.
  const last = (db.prepare("SELECT value FROM settings WHERE key = ?").get(FOLLOWUP_EMAILS_LAST_RUN) as { value?: string } | undefined)?.value || "";
  if (last >= today) return { skipped: "already_sent" };
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(FOLLOWUP_EMAILS_LAST_RUN, today);
  let sent = 0, failed = 0;
  for (const { user, items } of dueFollowupsByPerson(db, config, today)) {
    const body = renderFollowupEmail(config, user.name, today, items);
    try {
      await mailer.send({ from: { email: config.notifyEmailFrom, name: senderName(config) }, to: user.email, ...body, attachments: [] });
      sent++;
    } catch { failed++; }
  }
  return { sent, failed };
}

// ---------- each person's own switch ----------

export function registerNotificationPrefs(app: FastifyInstance, db: DB, config: NotifyConfig, deps: { requireUser: any; mailer?: Mailer }) {
  const pre = { preHandler: deps.requireUser };
  const state = (userId: number) => {
    const r = db.prepare("SELECT followup_emails FROM users WHERE id = ?").get(userId) as { followup_emails?: number } | undefined;
    return { followupEmails: { available: !!(config.followupEmailsEnabled && deps.mailer), on: !!(r && r.followup_emails) } };
  };
  app.get("/api/account/notifications", pre, async (req: FastifyRequest) => state(req.user!.id));
  app.put("/api/account/notifications", pre, async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body || {}) as any;
    if (typeof b.followupEmails !== "boolean") return reply.code(400).send({ error: "Send followupEmails as true or false." });
    db.prepare("UPDATE users SET followup_emails = ? WHERE id = ?").run(b.followupEmails ? 1 : 0, req.user!.id);
    logActivity(db, { id: req.user!.id, email: req.user!.email, ip: req.ip }, "setting_edit", "user", String(req.user!.id),
      `Turned ${b.followupEmails ? "on" : "off"} the morning follow-up email`);
    return state(req.user!.id);
  });
}
