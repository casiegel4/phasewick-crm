// IQ Sig layer: the IQ Sig company proposal outline. Seeded once on the demo instance without Clients (the body is
// brands/iqsig/fixtures/proposal-template.txt; the Node app reads it from disk, the iqsig Worker build embeds it).
// The browser preselects it in the AI draft dialog through bootstrap.preferredProposalTemplateId (see ./ui.ts).
import type { DB } from "../../db.js";
import { ensureProposalTemplate } from "../../default-proposal-template.js";

export const IQSIG_PROPOSAL_TEMPLATE_ID = "pt00000000d001";
export const IQSIG_PROPOSAL_TEMPLATE_NAME = "IQ Sig proposal template";

/** Seed only on demo instances without Clients that show sample notices (the original iqsig demo setup). */
export function shouldSeedIqsigProposalTemplate(config: { clientsEnabled: boolean; sampleNotices: boolean }): boolean {
  return !config.clientsEnabled && config.sampleNotices;
}

/** Inserts the IQ Sig outline once per database (no-op after an Admin deletes it). */
export function ensureIqsigProposalTemplate(db: DB, body: string): boolean {
  return ensureProposalTemplate(db, { id: IQSIG_PROPOSAL_TEMPLATE_ID, name: IQSIG_PROPOSAL_TEMPLATE_NAME }, body);
}
