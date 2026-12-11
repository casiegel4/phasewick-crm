// Settings > Integrations: SAM.gov (sam.ts) and GovWin (govwin.ts). Both are off until their secrets are set on the server.
// GET /api/integrations reports only whether each one is configured, never a key. Shared by app/src/app.ts and the Worker.
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import { can } from "./records.js";
import type { Helpers } from "./features.js";
import { registerSamRoutes, samStatus, type SamDeps } from "./sam.js";
import { govwinStatus, registerGovwinRoutes, type GovwinDeps } from "./govwin.js";

export interface IntegrationDeps { sam: SamDeps; govwin: GovwinDeps }

export function registerIntegrationRoutes(app: FastifyInstance, db: DB, helpers: Helpers, deps: IntegrationDeps) {
  app.get("/api/integrations", { preHandler: helpers.requireUser }, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return helpers.deny(reply, "Only Admins can see integrations.");
    return { sam: samStatus(db, deps.sam, req.user!), govwin: govwinStatus(deps.govwin) };
  });
  registerSamRoutes(app, db, helpers, deps.sam);
  registerGovwinRoutes(app, helpers, deps.govwin);
}
