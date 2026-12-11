// IQ Sig layer: the one object shared code sees (through app/src/brand-layer.ts). Built by the Node registry
// (app/src/brands/index.ts) and by the generated Worker module for the iqsig build (worker/src/generated/brand-layers.ts).
import type { BrandLayer } from "../../brand-layer.js";
import { IQSIG_PROPOSAL_TEMPLATE_ID, IQSIG_PROPOSAL_TEMPLATE_NAME, shouldSeedIqsigProposalTemplate } from "./proposal-template.js";
import { iqsigBootstrap, renderIqsigPage } from "./ui.js";
import { iqsigWelcomeKit } from "./welcome-email.js";

export const IQSIG_PRODUCT_NAME = "Phasewick";

export function createIqsigLayer(opts: { proposalTemplateBody: string; publicDir?: string }): BrandLayer {
  const body = String(opts.proposalTemplateBody || "");
  return {
    id: "iqsig",
    productName: IQSIG_PRODUCT_NAME,
    renderPage: renderIqsigPage,
    bootstrap: iqsigBootstrap,
    proposalTemplate: {
      id: IQSIG_PROPOSAL_TEMPLATE_ID,
      name: IQSIG_PROPOSAL_TEMPLATE_NAME,
      body: () => body,
      shouldSeed: shouldSeedIqsigProposalTemplate
    },
    welcomeEmail: iqsigWelcomeKit,
    ...(opts.publicDir ? { publicDir: opts.publicDir } : {})
  };
}
