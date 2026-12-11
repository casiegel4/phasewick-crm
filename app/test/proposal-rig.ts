// Shared rig for the FOR-27b proposal tests (proposal-sectioned, proposal-jobs, chat-proposal-intent): a scripted
// fake Messages API (per-call text / stop_reason / HTTP status / hang-until-timeout), PROPOSAL_PRO + Chat Home on, and a
// waitUntil collector. Worker twin: worker/test/proposal-rig.ts.
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiDeps } from "../src/ai.js";
import type { Config } from "../src/config.js";

export const KEY = "test-key-not-real";
export const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z");

export interface Reply { text?: string; stop?: string; status?: number; hang?: boolean }
export type Script = (i: number, body: any) => Reply | Promise<Reply>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const promptOf = (body: any): string => String(body?.messages?.[body.messages.length - 1]?.content ?? "");
export const isContinuation = (body: any) => /kind="partial"/.test(promptOf(body));
/** The H2 heading a section / continuation call asks for ("" for non-proposal calls). */
export const headingOf = (body: any): string =>
  /Write ONLY the "## ([^"]+)" section/.exec(promptOf(body))?.[1] ?? /The "## ([^"]+)" section in the kind="partial"/.exec(promptOf(body))?.[1] ?? "";
export const defaultText = (body: any) => {
  const h = headingOf(body);
  return h ? `## ${h}\nBody of ${h} [Pursuit] [TBD: confirm scope]` : "Plain chat answer.";
};

export interface RigOptions {
  config?: Partial<Config>;
  aiConfig?: Record<string, string>;
  script?: Script;
  /** false: no waitUntil hook (Node floating promise). Default: collect promises. */
  waitUntil?: boolean;
}

export async function proposalRig(o: RigOptions = {}) {
  const sent: any[] = [];
  const promises: Promise<unknown>[] = [];
  const state = { throwNow: false };
  const fetch = (async (_url: any, init: any = {}) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    const r = await (o.script ?? (() => ({})))(sent.length - 1, body);
    if (r.hang) {
      return new Promise<Response>((_res, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    }
    if (r.status && r.status !== 200) return json({ error: "boom" }, r.status);
    return json({
      id: "msg_test", type: "message", role: "assistant", model: body.model || "claude-haiku-5-5", stop_reason: r.stop ?? "end_turn",
      content: [{ type: "text", text: r.text ?? defaultText(body) }], usage: { input_tokens: 80, output_tokens: 40 }
    });
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: loadAiConfig(o.aiConfig || {}), apiKey: () => KEY, fetch,
    now: () => { if (state.throwNow) throw new Error("clock failure (test)"); return FIXED_MS; }
  };
  const { app, db } = await setup({ proposalProEnabled: true, chatHomeEnabled: true, ...o.config }, {
    ai: deps, waitUntil: o.waitUntil === false ? undefined : (p: Promise<unknown>) => { promises.push(p); }
  });
  const admin = await login(app, ADMIN);
  const as = async (role: "Editor" | "Manager" | "Member" | "Viewer", prefix = role.toLowerCase()) => {
    const email = `${prefix}@example.com`;
    const id = await addUser(db, email, role);
    return { id, email, client: await login(app, email) };
  };
  const pursuit = async (title = "Sample Cloud Pursuit", extra: Record<string, unknown> = {}, client = admin) =>
    (await client.send("POST", "/api/pursuits", { title, agency: "Example Agency", ...extra })).json();
  const pursuitWithSection = async (title = "Sample Cloud Pursuit", extra: Record<string, unknown> = {}) => {
    const p = await pursuit(title, extra);
    const s = (await admin.send("POST", `/api/pursuits/${p.id}/proposals`, { kind: "Proposal", title: "Volume I" })).json();
    return { p, s };
  };
  const settle = async () => { while (promises.length) await Promise.all(promises.splice(0)); };
  const usage = () => db.prepare("SELECT feature, status FROM ai_usage ORDER BY id").all() as Array<{ feature: string; status: string }>;
  const sectionBody = (id: string) => String((db.prepare("SELECT body FROM pursuit_proposals WHERE id = ?").get(id) as any)?.body ?? "");
  return { app, db, sent, promises, state, admin, as, pursuit, pursuitWithSection, settle, usage, sectionBody, deps };
}

export const draftUrl = (pid: string, sid: string) => `/api/pursuits/${pid}/proposals/${sid}/ai-draft`;

/** Signed-out POST with a valid pre-session CSRF token, so the request reaches the auth check (401). */
export async function signedOut(app: any, method: "GET" | "POST", url: string, payload?: unknown) {
  const token = (await app.inject({ method: "GET", url: "/api/auth/csrf" })).json().csrfToken;
  return app.inject({ method, url, payload: payload as any, headers: { "x-csrf-token": token }, cookies: { iqsig_csrf: token } });
}

/** A gate the fake model can wait on (to hold a job in 'running'). */
export function gate() {
  let open!: () => void;
  const p = new Promise<void>(r => { open = r; });
  return { wait: () => p, open };
}
