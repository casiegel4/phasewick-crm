// Seeds a brand's company proposal outline once, so AI draft / RFI / market survey / white paper flows have a
// pre-loaded template. Which outline (if any), its fixed id and name, and when to seed all come from the active brand
// layer (BrandLayer.proposalTemplate); this module only does the one-time insert. Shared by Node (app/src/app.ts) and
// the Worker (worker/src/app.ts).
import type { DB } from "./db.js";
import type { Config } from "./config.js";
import { brandLayerFor } from "./brand-layer.js";
import { MAX_TEMPLATE_BODY } from "./proposals.js";

export const DEFAULTED_PROPOSAL_TEMPLATE_SETTING = "seeded_default_proposal_template";

/**
 * Inserts a brand proposal template once per database.
 * If an Admin already deleted it (settings key present) or the fixed id exists, this is a no-op.
 * Returns true when a row was inserted.
 */
export function ensureProposalTemplate(db: DB, template: { id: string; name: string }, body: string): boolean {
  const text = String(body || "").trim().slice(0, MAX_TEMPLATE_BODY);
  if (!text) return false;
  const already = db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING) as { ok?: number } | undefined;
  if (already) return false;
  const existing = db.prepare("SELECT id FROM proposal_templates WHERE id = ?").get(template.id) as { id?: string } | undefined;
  if (existing) {
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(DEFAULTED_PROPOSAL_TEMPLATE_SETTING, new Date().toISOString());
    return false;
  }
  // Migration 022 creates proposal_templates; migrate() always runs before buildApp in both runtimes.
  db.transaction(() => {
    db.prepare("INSERT INTO proposal_templates (id, name, body, created_by) VALUES (?, ?, ?, NULL)")
      .run(template.id, template.name, text);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(DEFAULTED_PROPOSAL_TEMPLATE_SETTING, new Date().toISOString());
  })();
  return true;
}

/** Boot-time step: seeds the active brand's outline when its layer has one and its gate allows it. */
export function seedBrandProposalTemplate(db: DB, config: Pick<Config, "clientsEnabled" | "sampleNotices">): boolean {
  const template = brandLayerFor(config)?.proposalTemplate;
  if (!template || !template.shouldSeed(config)) return false;
  return ensureProposalTemplate(db, template, template.body());
}
