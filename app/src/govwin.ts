// GovWin IQ (Deltek) adapter stub. Deltek's API needs a paid subscription and OAuth client credentials plus a GovWin user
// (GOVWIN_CLIENT_ID, GOVWIN_CLIENT_SECRET, GOVWIN_USERNAME, GOVWIN_PASSWORD). Nothing here calls out: the adapter has no
// fetch, and until it is built every method refuses. Status reports only which setting names are missing, never values.
import type { FastifyInstance } from "fastify";
import { can } from "./records.js";
import type { Helpers } from "./features.js";

export const GOVWIN_KEYS = ["GOVWIN_CLIENT_ID", "GOVWIN_CLIENT_SECRET", "GOVWIN_USERNAME", "GOVWIN_PASSWORD"] as const;
export type GovwinKey = (typeof GOVWIN_KEYS)[number];
export const GOVWIN_NOT_CONFIGURED = "GovWin is not connected. Ask an Admin to connect it.";
export const GOVWIN_NOT_BUILT = "The GovWin adapter is a stub: the settings are present, but no GovWin calls are built yet.";

export interface GovwinDeps { credentials: () => Partial<Record<GovwinKey, string | undefined>> }

export const govwinFromEnv = (env: Record<string, unknown>): GovwinDeps["credentials"] => () =>
  Object.fromEntries(GOVWIN_KEYS.map(k => [k, typeof env[k] === "string" ? (env[k] as string) : undefined]));

const missing = (deps: GovwinDeps) => { const c = deps.credentials(); return GOVWIN_KEYS.filter(k => !c[k]?.trim()); };
export const govwinConfigured = (deps: GovwinDeps) => missing(deps).length === 0;

export function govwinStatus(deps: GovwinDeps) {
  const gaps = missing(deps), configured = !gaps.length;
  return { configured, connected: false, enabled: false, missing: gaps, reason: configured ? GOVWIN_NOT_BUILT : GOVWIN_NOT_CONFIGURED };
}

export interface GovwinOpportunity { id: string; title: string; agency: string; naics: string; due: string; link: string }
export interface GovwinAdapter { searchOpportunities(query: { keywords?: string; naics?: string[] }): Promise<GovwinOpportunity[]> }

export class GovwinUnavailable extends Error {
  constructor(public code: "not_configured" | "not_built") { super(code === "not_configured" ? GOVWIN_NOT_CONFIGURED : GOVWIN_NOT_BUILT); }
}

/** The shape a real adapter will fill in. It is given no fetch, so it cannot reach GovWin. */
export function createGovwinAdapter(deps: GovwinDeps): GovwinAdapter {
  return {
    async searchOpportunities() { throw new GovwinUnavailable(govwinConfigured(deps) ? "not_built" : "not_configured"); }
  };
}

export function registerGovwinRoutes(app: FastifyInstance, { requireUser, deny }: Helpers, deps: GovwinDeps) {
  app.post("/api/integrations/govwin/test", { preHandler: requireUser }, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage the GovWin connection.");
    if (!govwinConfigured(deps)) return reply.code(409).send({ error: GOVWIN_NOT_CONFIGURED, code: "not_configured" });
    return reply.code(501).send({ error: GOVWIN_NOT_BUILT, code: "not_built" });
  });
}
