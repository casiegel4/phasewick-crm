// Proposal templates and per-pursuit proposal sections. People write and edit sections by hand on a pursuit's
// Proposal tab; there is no AI drafting. Shared by app/src/app.ts and worker/src/app.ts.
// Template management uses the `editProfile` capability (Admin and Editor by default; editable in Role permissions).
// Section writes use the same permission rules as editing the parent pursuit (Member own-only -> 404 for not-owned; Viewer -> 403).
// The proposal_draft_jobs table (migration) is left in the database, unused.
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";
import { diff, logActivity, type Actor } from "./activity.js";
import { COLLECTIONS, can, canEditProfile, canSeePursuit, seesPursuit, getOne, newId, type SessionUser } from "./records.js";

export const PROPOSAL_KINDS = ["RFI response", "Market survey", "White paper", "Solution brief", "Pitch deck outline", "Proposal"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const PROPOSAL_STATUSES = ["Draft", "In review", "Final"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const MAX_TEMPLATE_NAME = 120;
export const MAX_TEMPLATE_BODY = 200_000;
export const MAX_SECTION_TITLE = 200;
export const MAX_SECTION_BODY = 200_000;

export interface ProposalTemplate {
  id: string;
  name: string;
  body: string;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface PursuitProposal {
  id: string;
  pursuitId: string;
  kind: ProposalKind;
  title: string;
  body: string;
  status: ProposalStatus;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

const fromTemplate = (r: any): ProposalTemplate | null => r ? {
  id: r.id,
  name: r.name || "",
  body: r.body || "",
  createdBy: r.created_by ?? null,
  createdAt: r.created_at || "",
  updatedAt: r.updated_at || ""
} : null;

const fromSection = (r: any): PursuitProposal | null => r ? {
  id: r.id,
  pursuitId: r.pursuit_id || "",
  kind: r.kind as ProposalKind,
  title: r.title || "",
  body: r.body || "",
  status: r.status as ProposalStatus,
  createdBy: r.created_by ?? null,
  createdAt: r.created_at || "",
  updatedAt: r.updated_at || ""
} : null;

export const listProposalTemplates = (db: DB): ProposalTemplate[] =>
  (db.prepare("SELECT * FROM proposal_templates ORDER BY lower(name), id").all() as any[]).map(r => fromTemplate(r)!);

export const getProposalTemplate = (db: DB, id: string): ProposalTemplate | null =>
  fromTemplate(db.prepare("SELECT * FROM proposal_templates WHERE id = ?").get(id));

export const listPursuitProposals = (db: DB, pursuitId?: string): PursuitProposal[] =>
  (pursuitId
    ? (db.prepare("SELECT * FROM pursuit_proposals WHERE pursuit_id = ? ORDER BY created_at DESC, id DESC").all(pursuitId) as any[])
    : (db.prepare("SELECT * FROM pursuit_proposals ORDER BY created_at DESC, id DESC").all() as any[])
  ).map(r => fromSection(r)!);

export const getPursuitProposal = (db: DB, pursuitId: string, sectionId: string): PursuitProposal | null =>
  fromSection(db.prepare("SELECT * FROM pursuit_proposals WHERE id = ? AND pursuit_id = ?").get(sectionId, pursuitId));

export function cleanTemplate(input: unknown, partial: boolean): { values: Record<string, string>; errors: Record<string, string> } {
  const src = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const values: Record<string, string> = {}, errors: Record<string, string> = {};
  if (!partial || "name" in src) {
    const name = typeof src.name === "string" ? src.name.trim() : "";
    if (!name) errors.name = "Template name is required.";
    else if (name.length > MAX_TEMPLATE_NAME) errors.name = `Keep the name under ${MAX_TEMPLATE_NAME} characters.`;
    values.name = name;
  }
  if (!partial || "body" in src) {
    const body = src.body == null ? "" : typeof src.body === "string" ? src.body : "";
    if (src.body != null && typeof src.body !== "string") errors.body = "Template body must be text.";
    else if (body.length > MAX_TEMPLATE_BODY) errors.body = `Keep the template under ${MAX_TEMPLATE_BODY.toLocaleString("en-US")} characters.`;
    values.body = body;
  }
  return { values, errors };
}

export function cleanSection(input: unknown, partial: boolean): { values: Record<string, string>; errors: Record<string, string> } {
  const src = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const values: Record<string, string> = {}, errors: Record<string, string> = {};
  if (!partial || "kind" in src) {
    const kind = typeof src.kind === "string" ? src.kind.trim() : "";
    const v = kind || (partial ? "" : "Proposal");
    if (!(PROPOSAL_KINDS as readonly string[]).includes(v)) errors.kind = `Choose one of: ${PROPOSAL_KINDS.join(", ")}.`;
    values.kind = v;
  }
  if (!partial || "title" in src) {
    const title = typeof src.title === "string" ? src.title.trim() : "";
    if (!title) errors.title = "Title is required.";
    else if (title.length > MAX_SECTION_TITLE) errors.title = `Keep the title under ${MAX_SECTION_TITLE} characters.`;
    values.title = title;
  }
  if (!partial || "body" in src) {
    const body = src.body == null ? "" : typeof src.body === "string" ? src.body : "";
    if (src.body != null && typeof src.body !== "string") errors.body = "Section text must be text.";
    else if (body.length > MAX_SECTION_BODY) errors.body = `Keep the section under ${MAX_SECTION_BODY.toLocaleString("en-US")} characters.`;
    values.body = body;
  }
  if (!partial || "status" in src) {
    const status = typeof src.status === "string" ? src.status.trim() : "";
    const v = status || (partial ? "" : "Draft");
    if (!(PROPOSAL_STATUSES as readonly string[]).includes(v)) errors.status = `Choose one of: ${PROPOSAL_STATUSES.join(", ")}.`;
    values.status = v;
  }
  return { values, errors };
}

/** Inserts a proposal section (values already validated by cleanSection) and logs it, exactly as POST /proposals does. */
export function createProposalSection(
  db: DB, actor: Actor, user: SessionUser, pursuit: Record<string, any>, values: Record<string, string>
): PursuitProposal {
  const pursuitId = String(pursuit.id);
  const id = newId("pp");
  db.transaction(() => {
    db.prepare("INSERT INTO pursuit_proposals (id, pursuit_id, kind, title, body, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, pursuitId, values.kind, values.title, values.body, values.status, user.id);
    logActivity(db, actor, "create", "proposal", id, `Added ${values.kind} section "${values.title}" on "${pursuit.title}"`, { pursuitId, kind: values.kind, title: values.title, status: values.status });
  })();
  return getPursuitProposal(db, pursuitId, id)!;
}

export function registerProposalRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, fields: Record<string, string>) =>
    reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });

  // ---------- proposal templates (editProfile capability: Admin & Editor by default) ----------
  app.get("/api/proposal-templates", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view records.");
    return {
      templates: listProposalTemplates(db),
      canManage: canEditProfile(req.user!),
      maxChars: MAX_TEMPLATE_BODY
    };
  });

  app.post("/api/proposal-templates", pre, async (req, reply) => {
    if (!canEditProfile(req.user!)) return deny(reply, "Your role cannot manage proposal templates.");
    const { values, errors } = cleanTemplate(req.body, false);
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("pt");
    db.transaction(() => {
      db.prepare("INSERT INTO proposal_templates (id, name, body, created_by) VALUES (?, ?, ?, ?)")
        .run(id, values.name, values.body, req.user!.id);
      logActivity(db, actorOf(req), "create", "proposal_template", id, `Added proposal template "${values.name}"`, { name: values.name, chars: values.body.length });
    })();
    return reply.code(201).send(getProposalTemplate(db, id));
  });

  app.put("/api/proposal-templates/:id", pre, async (req, reply) => {
    if (!canEditProfile(req.user!)) return deny(reply, "Your role cannot manage proposal templates.");
    const id = String((req.params as any).id || "");
    const before = getProposalTemplate(db, id);
    if (!before) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanTemplate(req.body, true);
    if (Object.keys(errors).length) return bad(reply, errors);
    const merged = { ...before, ...values };
    const changes = diff(before as unknown as Record<string, unknown>, merged as unknown as Record<string, unknown>, ["name", "body"]);
    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare("UPDATE proposal_templates SET name = ?, body = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
        .run(merged.name, merged.body, id);
      logActivity(db, actorOf(req), "edit", "proposal_template", id, `Edited proposal template "${merged.name}"`, { name: merged.name, chars: merged.body.length });
    })();
    return getProposalTemplate(db, id);
  });

  app.delete("/api/proposal-templates/:id", pre, async (req, reply) => {
    if (!canEditProfile(req.user!)) return deny(reply, "Your role cannot manage proposal templates.");
    const id = String((req.params as any).id || "");
    const before = getProposalTemplate(db, id);
    if (!before) return reply.code(404).send({ error: "Not found." });
    db.transaction(() => {
      db.prepare("DELETE FROM proposal_templates WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "proposal_template", id, `Deleted proposal template "${before.name}"`, { name: before.name });
    })();
    return { ok: true };
  });

  // ---------- pursuit proposal sections (permissions match editing the pursuit) ----------
  app.get("/api/pursuits/:id/proposals", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view records.");
    const pursuitId = String((req.params as any).id || "");
    const pursuit = getOne(db, COLLECTIONS.pursuits, pursuitId);
    if (!pursuit || !canSeePursuit(req.user!, pursuit)) return reply.code(404).send({ error: "Not found." });
    return {
      pursuitId,
      kinds: [...PROPOSAL_KINDS],
      statuses: [...PROPOSAL_STATUSES],
      canEdit: can.edit(req.user!, pursuit),
      items: listPursuitProposals(db, pursuitId)
    };
  });

  app.post("/api/pursuits/:id/proposals", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit pursuits.");
    const pursuitId = String((req.params as any).id || "");
    const pursuit = getOne(db, COLLECTIONS.pursuits, pursuitId);
    if (!pursuit || !can.edit(req.user!, pursuit) || !seesPursuit(req.user!, pursuit)) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanSection(req.body, false);
    if (Object.keys(errors).length) return bad(reply, errors);
    return reply.code(201).send(createProposalSection(db, actorOf(req), req.user!, pursuit, values));
  });

  app.put("/api/pursuits/:id/proposals/:sectionId", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit pursuits.");
    const pursuitId = String((req.params as any).id || "");
    const sectionId = String((req.params as any).sectionId || "");
    const pursuit = getOne(db, COLLECTIONS.pursuits, pursuitId);
    if (!pursuit || !can.edit(req.user!, pursuit) || !seesPursuit(req.user!, pursuit)) return reply.code(404).send({ error: "Not found." });
    const before = getPursuitProposal(db, pursuitId, sectionId);
    if (!before) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanSection(req.body, true);
    if (Object.keys(errors).length) return bad(reply, errors);
    const merged = { ...before, ...values };
    const changes = diff(before as unknown as Record<string, unknown>, merged as unknown as Record<string, unknown>, ["kind", "title", "body", "status"]);
    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare("UPDATE pursuit_proposals SET kind = ?, title = ?, body = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND pursuit_id = ?")
        .run(merged.kind, merged.title, merged.body, merged.status, sectionId, pursuitId);
      logActivity(db, actorOf(req), "edit", "proposal", sectionId, `Edited ${merged.kind} section "${merged.title}" on "${pursuit.title}"`, { pursuitId, fields: Object.keys(changes) });
    })();
    return getPursuitProposal(db, pursuitId, sectionId);
  });

  app.delete("/api/pursuits/:id/proposals/:sectionId", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit pursuits.");
    const pursuitId = String((req.params as any).id || "");
    const sectionId = String((req.params as any).sectionId || "");
    const pursuit = getOne(db, COLLECTIONS.pursuits, pursuitId);
    if (!pursuit || !can.edit(req.user!, pursuit) || !seesPursuit(req.user!, pursuit)) return reply.code(404).send({ error: "Not found." });
    const before = getPursuitProposal(db, pursuitId, sectionId);
    if (!before) return reply.code(404).send({ error: "Not found." });
    db.transaction(() => {
      db.prepare("DELETE FROM pursuit_proposals WHERE id = ? AND pursuit_id = ?").run(sectionId, pursuitId);
      logActivity(db, actorOf(req), "delete", "proposal", sectionId, `Deleted ${before.kind} section "${before.title}" on "${pursuit.title}"`, { pursuitId, kind: before.kind, title: before.title });
    })();
    return { ok: true };
  });
}
