// Welcome email: builds the HTML/text bodies from welcome-email-template.ts and sends them through an injected
// Mailer. Runs in both the Node app and the Worker, so no node: imports, no fs, no process.env here — the caller
// (app.ts) supplies config values and the Mailer/asset loader.
// The copy, sender name, subject and attachments come from the active brand layer's welcome kit (BrandWelcomeKit in
// brand-layer.ts); this module only loads assets, picks the kit and sends with a timeout.
import type { Config } from "./config.js";
import { fallbackWelcomeKit, welcomeKitByBrand, welcomeKitFor } from "./brand-layer.js";

export interface MailAttachment {
  content: Uint8Array;
  filename: string;
  type: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

export interface MailMessage {
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  attachments: MailAttachment[];
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export interface WelcomeAssets {
  guide: Uint8Array;
  mark: Uint8Array;
}

export interface WelcomeDeps {
  mailer?: Mailer;
  /** May return undefined (sync) when any asset is missing, a ready WelcomeAssets object, or a Promise of one. */
  loadAssets?: () => WelcomeAssets | Promise<WelcomeAssets> | undefined;
  /** Milliseconds to wait for mailer.send() before giving up. Default 10000. */
  timeoutMs?: number;
}

export type WelcomeEmailResult = { sent: true } | { sent: false; reason: "no_mailer" | "no_assets" | "send_failed" | "timeout" };

/** First whitespace-separated token of a full name, or "there" when empty. */
export function firstName(fullName: string): string {
  const token = String(fullName ?? "").trim().split(/\s+/)[0];
  return token || "there";
}

const escapeHtml = (s: string) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** Brand name of a welcome email. The brand layer brings its own (app/src/brands/<id>/welcome-email.ts): the iqsig
 *  layer's Phasewick one is "phasewick". This module holds no brand copy of its own. */
export type WelcomeBrand = string;

export interface RenderWelcomeOpts {
  firstName: string;
  email: string;
  tempPassword: string;
  signInUrl: string;
  replyToConfigured: boolean;
  /** Brand to render. Omitted means the fallback kit, if a layer sets one. */
  brand?: WelcomeBrand;
}

/** Fills a brand template's placeholders, HTML-escaping every value. Used by the brand layers' renderers. */
export function fillWelcomeTemplate(template: string, v: { firstName: string; email: string; tempPassword: string; signInUrl: string; helpLine: string }): string {
  return template
    .replace(/\{\{first_name\}\}/g, escapeHtml(v.firstName))
    .replace(/\{\{email\}\}/g, escapeHtml(v.email))
    .replace(/\{\{temp_password\}\}/g, escapeHtml(v.tempPassword))
    .replace(/\{\{sign_in_url\}\}/g, escapeHtml(v.signInUrl))
    .replace(/\{\{sign_in_host\}\}/g, escapeHtml(hostOf(v.signInUrl)))
    .replace(/\{\{help_line\}\}/g, escapeHtml(v.helpLine));
}

/** Renders the welcome email's HTML (every substituted value HTML-escaped) and a plain-text alternative
 *  (same facts, unescaped — the text part is read as-is by mail clients, never interpreted as markup), using the
 *  brand layer's kit. Throws when that brand is not in this build. */
export function renderWelcome(opts: RenderWelcomeOpts): { html: string; text: string } {
  const kit = opts.brand ? welcomeKitByBrand(opts.brand) : fallbackWelcomeKit();
  if (!kit) throw new Error(`welcome email brand not in this build: ${opts.brand ?? "(fallback)"}`);
  const { brand: _brand, ...rest } = opts;
  return kit.render(rest);
}

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError("welcome email send timed out")), ms);
    p.then(
      v => { clearTimeout(timer); resolve(v); },
      e => { clearTimeout(timer); reject(e); }
    );
  });
}

/** Sends the welcome email for a just-created user. Never throws — every failure resolves to {sent:false, reason}.
 *  Never logs the password, the email body, or the recipient address; console.error carries only a fixed message
 *  and an error code/name (a provider error's .message could itself echo the password or address back to us). */
export async function sendWelcomeEmail(
  deps: WelcomeDeps,
  config: Pick<Config, "welcomeEmailFrom" | "welcomeEmailReplyTo" | "publicUrl">,
  user: { name: string; email: string },
  tempPassword: string
): Promise<WelcomeEmailResult> {
  if (!deps.mailer) return { sent: false, reason: "no_mailer" };

  let assets: WelcomeAssets | undefined;
  try {
    const result = deps.loadAssets ? deps.loadAssets() : undefined;
    assets = result === undefined ? undefined : await result;
  } catch {
    assets = undefined;
  }
  if (!assets) return { sent: false, reason: "no_assets" };

  // The brand layer that claims this PUBLIC_URL (the iqsig layer claims its own host), else the fallback kit if a
  // layer sets one. Without either there is nothing to send.
  const kit = welcomeKitFor(config.publicUrl);
  if (!kit || !assets.guide || !assets.mark || !kit.hasAssets(assets)) return { sent: false, reason: "no_assets" };

  const signInUrl = config.publicUrl || kit.fallbackSignInUrl;
  const replyToConfigured = !!config.welcomeEmailReplyTo;
  const { html, text } = kit.render({ firstName: firstName(user.name), email: user.email, tempPassword, signInUrl, replyToConfigured });

  const message: MailMessage = {
    from: { email: config.welcomeEmailFrom, name: kit.senderName },
    to: user.email,
    subject: kit.subject,
    html,
    text,
    ...(replyToConfigured ? { replyTo: config.welcomeEmailReplyTo } : {}),
    attachments: kit.attachments({ guide: assets.guide, mark: assets.mark })
  };

  const timeoutMs = deps.timeoutMs ?? 10000;
  try {
    await withTimeout(deps.mailer.send(message), timeoutMs);
    return { sent: true };
  } catch (err) {
    if (err instanceof TimeoutError) {
      console.error("Welcome email send timed out.", "timeout");
      return { sent: false, reason: "timeout" };
    }
    console.error("Welcome email send failed.", err instanceof Error ? err.name : "Error");
    return { sent: false, reason: "send_failed" };
  }
}
