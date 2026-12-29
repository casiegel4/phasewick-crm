/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Worker entry: the front Worker forwards every request to one Durable Object ("main"), which runs the whole app
// against its SQLite storage. All database access is synchronous inside the object.
import { DurableObject } from "cloudflare:workers";
import { buildApp } from "./app.js";
import { aiKeyFromEnv, loadAiConfig, type AiDeps } from "../../app/src/ai.js";
import { loadAuthConfig } from "../../app/src/oidc.js";
import { SCHEDULED_ACTOR, loadSamConfig, runSamSync, samConfigured, type SamDeps } from "../../app/src/sam.js";
import { govwinFromEnv } from "../../app/src/govwin.js";
import { loadConfig } from "./config.js";
import { cuiProblemMessage, cuiProblems } from "../../app/src/hardening.js";
import { seedStep } from "./do-seed.js";
import { migrate } from "./migrate.js";
import { applyOwnerEmail } from "../../app/src/owner.js";
import { syncAgreementFollowups } from "../../app/src/partners.js";
import { recordPipelineSnapshot } from "../../app/src/pipeline-history.js";
import { OWNERSHIP_NOTICE } from "./ownership.js";
import { setPbkdf2Iterations } from "./security.js";
import { asAppDb, createShimDb, durableObjectExecutor } from "./sqlite-shim.js";
import type { MiniApp } from "./mini-fastify.js";
import type { Mailer, WelcomeAssets } from "../../app/src/welcome-email.js";
import { isSendEmailBinding, mailerFromBinding } from "./welcome-mailer.js";
import { sendFollowupEmails, type FollowupEmailRun } from "../../app/src/notify-email.js";
import { EMAIL_ASSETS } from "./generated/email-assets.js";
import { MANUAL } from "./generated/manual.js";
import type { EmbeddedManual } from "../../app/src/manual.js";

// Keep the proprietary notice in the Worker bundle only. Never interpolate into HTML, static assets, logs of user data, or handler responses.
void OWNERSHIP_NOTICE;

export interface Env {
  CRM_DO: DurableObjectNamespace<CrmDO>;
  [key: string]: unknown;
}

const samKey = (env: Env) => (typeof env.SAM_GOV_API_KEY === "string" && env.SAM_GOV_API_KEY.trim() ? env.SAM_GOV_API_KEY : undefined);
export const samDepsFor = (env: Env): SamDeps => ({ config: loadSamConfig(env), apiKey: () => samKey(env), fetch: (...a) => globalThis.fetch(...a) });
const aiDepsFor = (env: Env): AiDeps => ({
  // AI_PROVIDER picks the secret: ANTHROPIC_API_KEY (default) or OPENROUTER_API_KEY.
  config: loadAiConfig(env), apiKey: () => aiKeyFromEnv(env), fetch: (...a) => globalThis.fetch(...a)
});

// Welcome and notification email: env.EMAIL is the optional send_email binding; without it (before Email Sending is
// onboarded) mailerFor returns undefined and sendWelcomeEmail
// resolves {sent:false, reason:"no_mailer"} — it never throws.
const mailerFor = (env: Env): Mailer | undefined => (isSendEmailBinding(env.EMAIL) ? mailerFromBinding(env.EMAIL) : undefined);

const decodeBase64 = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

// EMAIL_ASSETS (src/generated/email-assets.ts) is {} unless build-assets.mjs ran with --email-assets. Decoded once per
// isolate and cached; undefined when either asset is missing.
let welcomeAssetsCache: { value: WelcomeAssets | undefined } | undefined;
function manualFromGenerated(): EmbeddedManual {
  return MANUAL;
}

function welcomeAssetsFromGenerated(): WelcomeAssets | undefined {
  if (!welcomeAssetsCache) {
    const { guide, mark } = EMAIL_ASSETS;
    welcomeAssetsCache = { value: guide && mark ? { guide: decodeBase64(guide), mark: decodeBase64(mark) } : undefined };
  }
  return welcomeAssetsCache.value;
}

export class CrmDO extends DurableObject<Env> {
  private app!: MiniApp;
  private readonly db = asAppDb(createShimDb(durableObjectExecutor(this.ctx.storage as any)));
  private readonly sam = samDepsFor(this.env);
  private readonly ai = aiDepsFor(this.env);
  private seeded = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    setPbkdf2Iterations(env.PBKDF2_ITERATIONS);
    ctx.blockConcurrencyWhile(async () => {
      migrate(this.db);
      applyOwnerEmail(this.db, env.OWNER_EMAIL, msg => console.log(msg));
      const config = loadConfig(env);
      this.app = await buildApp(config, this.db, {
        ai: this.ai,
        // MFA_ENCRYPTION_KEY, SSO_REQUIRED and OIDC_* come from Worker vars and secrets, as in the Node app's environment.
        auth: loadAuthConfig(env, config.publicUrl),
        // SAM_GOV_API_KEY and GOVWIN_* are Worker secrets; without them every integration route answers 409.
        sam: this.sam,
        govwin: { credentials: govwinFromEnv(env) },
        mailer: mailerFor(env),
        loadAssets: welcomeAssetsFromGenerated,
        loadManual: manualFromGenerated,
        // Keep background work (like notification emails) alive after the response is sent.
        waitUntil: (p) => this.ctx.waitUntil(p)
      });
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.seeded && new URL(request.url).pathname !== "/healthz") {
      await this.ctx.blockConcurrencyWhile(async () => {
        if (!this.seeded) this.seeded = await seedStep(this.db, this.env, msg => console.log(msg));
        // OWNER_EMAIL may name an account the first-run seed only just created.
        if (this.seeded) applyOwnerEmail(this.db, this.env.OWNER_EMAIL, msg => console.log(msg));
      });
    }
    return this.app.handle(request, request.headers.get("x-client-ip") || "");
  }

  /** Called by the cron trigger through RPC: every scheduled job, each on its own so one failing does not stop the other.
   * The agreement expiry follow-ups, the follow-up reminder email and the SAM.gov pull run when the UTC hour is 11 (the
   * cron in worker/wrangler.jsonc is daily at 11 UTC). Returns counts only; secrets/content are never in the result. */
  async runScheduled(scheduledAtMs: number = Date.now()) {
    const atHour11 = new Date(scheduledAtMs).getUTCHours() === 11;
    // undefined: this tick is not the daily hour, so the job was not attempted (not a failure). null: it ran and threw.
    let followups: number | null | undefined;
    if (atHour11) {
      followups = null;
      try { followups = syncAgreementFollowups(this.db).length; } catch { /* reported as null */ }
    }
    // Morning follow-up reminder email (FOLLOWUP_EMAILS_ENABLED, off by default), once a day at the same hour.
    let followupEmails: FollowupEmailRun | "failed" | undefined;
    if (atHour11) {
      try {
        const r = await sendFollowupEmails(this.db, loadConfig(this.env), mailerFor(this.env));
        // Turned off (the default): leave it out of the result, as if the job did not exist.
        if (!("skipped" in r && r.skipped === "off")) followupEmails = r;
      } catch { followupEmails = "failed"; }
    }
    // The day's pipeline totals, for the charts over time. Not part of the result: a failure is only logged.
    if (atHour11) {
      try { recordPipelineSnapshot(this.db); } catch { console.log("The daily pipeline totals could not be saved."); }
    }
    let sam: { imported: number; duplicates: number; failed: number } | { skipped: string } | "failed" | undefined;
    if (atHour11 && samConfigured(this.sam)) {
      try {
        const r = await runSamSync(this.db, this.sam, SCHEDULED_ACTOR, "scheduled");
        sam = "ok" in r ? { imported: r.imported, duplicates: r.duplicates, failed: r.errors.length } : { skipped: r.error };
      } catch { sam = "failed"; }
    }
    return { followups, ...(followupEmails !== undefined ? { followupEmails } : {}), ...(sam !== undefined ? { sam } : {}) };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // CUI_MODE: answer every request with 503 until the settings CUI needs are in place. Names settings, never values.
    const cuiIssues = cuiProblems(k => (typeof (env as any)[k] === "string" ? (env as any)[k] : undefined), loadConfig(env), "worker");
    if (cuiIssues.length) {
      console.log(cuiProblemMessage(cuiIssues));
      return new Response(cuiProblemMessage(cuiIssues), { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
    const headers = new Headers(request.headers);
    // Only the address Cloudflare saw is trusted; a client-supplied x-client-ip is overwritten.
    headers.set("x-client-ip", request.headers.get("cf-connecting-ip") || "");
    const stub = env.CRM_DO.get(env.CRM_DO.idFromName("main"));
    // Buffer the body so the DO can answer (e.g. a 403) without leaving a half-read stream behind in workerd.
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const body = hasBody ? await request.arrayBuffer() : undefined;
    return stub.fetch(new Request(request.url, { method: request.method, headers, redirect: "manual", body: body && body.byteLength ? body : undefined }));
  },

  // Cron trigger (wrangler.jsonc "triggers"), daily at 11 UTC (see CrmDO.runScheduled for the jobs).
  // Without SAM_GOV_API_KEY the SAM.gov job is skipped and nothing leaves the Worker.
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const stub = env.CRM_DO.get(env.CRM_DO.idFromName("main"));
    ctx.waitUntil(stub.runScheduled(_controller.scheduledTime).then(r => {
      if (r.followups === null) console.log("Agreement expiry follow-ups failed.");
      else if (r.followups) console.log(`Added ${r.followups} agreement expiry follow-up${r.followups === 1 ? "" : "s"}.`);
      if (r.followupEmails === "failed") console.log("Follow-up reminder emails failed.");
      else if (r.followupEmails && "sent" in r.followupEmails) console.log(`Follow-up reminder emails: ${JSON.stringify(r.followupEmails)}`);
      if (r.sam === "failed") console.log("SAM.gov scheduled sync failed.");
      else if (r.sam) console.log(`SAM.gov scheduled sync: ${JSON.stringify(r.sam)}`);
    }, () => console.log("Scheduled jobs failed.")));
  }
} satisfies ExportedHandler<Env>;
