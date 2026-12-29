// Visual capability roadmap: links pursuits to platforms and COCOMs on either the shared company roadmap
// (owner_user_id IS NULL) or a user's individual roadmap (owner_user_id = user.id).
// Shared roadmap writes require the `editRoadmap` capability; individual roadmap writes require normal record write
// capabilities (so Viewers get 403 on all writes, while Members/Editors/Managers/Admins may manage their own roadmap).
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";
import { diff, logActivity } from "./activity.js";
import { can, canSeePursuit, newId, type SessionUser } from "./records.js";

export const COCOMS = [
  "AFRICOM", "CENTCOM", "CYBERCOM", "EUCOM", "INDOPACOM",
  "NORTHCOM", "SOCOM", "SOUTHCOM", "SPACECOM", "STRATCOM", "TRANSCOM", "Other"
] as const;
export type Cocom = (typeof COCOMS)[number];

export const ROADMAP_STATUSES = ["Planned", "In Progress", "Fielded", "On Hold", "Completed"] as const;
export type RoadmapStatus = (typeof ROADMAP_STATUSES)[number];

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const isDate = (s: string) => {
  const m = ISO.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

const RM_SELECT = `SELECT r.*, p.title AS pursuit_title, p.agency AS pursuit_agency, p.stage AS pursuit_stage, p.created_by AS pursuit_created_by, p.owner AS pursuit_owner
  FROM roadmap_items r LEFT JOIN pursuits p ON p.id = r.pursuit_id`;
const RM_FIELDS = ["pursuitId", "platform", "cocom", "startDate", "endDate", "status", "notes"];

export interface RoadmapItem {
  id: string;
  pursuitId: string;
  pursuitTitle: string;
  pursuitAgency: string;
  pursuitStage: string;
  platform: string;
  cocom: string;
  startDate: string;
  endDate: string;
  status: string;
  notes: string;
  ownerUserId: number | null;
  scope: "company" | "mine";
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

const fromRow = (r: any, user?: SessionUser | null): RoadmapItem | null => {
  if (!r) return null;
  const visible = !r.pursuit_id || canSeePursuit(user, { createdBy: r.pursuit_created_by ?? null, owner: r.pursuit_owner });
  return {
    id: r.id,
    pursuitId: visible ? (r.pursuit_id || "") : "",
    pursuitTitle: visible ? (r.pursuit_title || "") : "",
    pursuitAgency: visible ? (r.pursuit_agency || "") : "",
    pursuitStage: visible ? (r.pursuit_stage || "") : "",
    platform: r.platform || "",
    cocom: r.cocom || "Other",
    startDate: r.start_date || "",
    endDate: r.end_date || "",
    status: r.status || "Planned",
    notes: r.notes || "",
    ownerUserId: r.owner_user_id ?? null,
    scope: r.owner_user_id == null ? "company" : "mine",
    createdBy: r.created_by ?? null,
    createdAt: r.created_at || "",
    updatedAt: r.updated_at || ""
  };
};

export function listRoadmap(db: DB, opts: { scope?: "company" | "mine"; userId?: number; user?: SessionUser | null; cocom?: string; platform?: string } = {}): RoadmapItem[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.scope === "mine") {
    where.push("r.owner_user_id = ?");
    args.push(opts.userId ?? opts.user?.id ?? -1);
  } else {
    where.push("r.owner_user_id IS NULL");
  }
  if (opts.cocom) {
    where.push("r.cocom = ?");
    args.push(opts.cocom);
  }
  const rows = (db.prepare(`${RM_SELECT} WHERE ${where.join(" AND ")} ORDER BY r.cocom, lower(r.platform), r.start_date, r.id`).all(...args) as any[])
    .map(r => fromRow(r, opts.user)!);
  const plat = String(opts.platform || "").trim().toLowerCase();
  return plat ? rows.filter(r => r.platform.toLowerCase().includes(plat)) : rows;
}

export const getRoadmapItem = (db: DB, id: string, user?: SessionUser | null): RoadmapItem | null =>
  fromRow(db.prepare(`${RM_SELECT} WHERE r.id = ?`).get(id), user);

export function cleanRoadmapItem(db: DB, input: unknown, partial: boolean, user?: SessionUser | null): { values: Record<string, any>; errors: Record<string, string> } {
  const src = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const values: Record<string, any> = {}, errors: Record<string, string> = {};
  const take = (k: string) => (partial && !(k in src) ? undefined : String(src[k] ?? "").trim());

  const pursuitId = take("pursuitId");
  if (pursuitId !== undefined) {
    if (pursuitId) {
      const pRow = typeof src.pursuitId === "string" && pursuitId.length <= 60
        ? (db.prepare("SELECT created_by, owner FROM pursuits WHERE id = ?").get(pursuitId) as { created_by: number | null; owner: string } | undefined)
        : undefined;
      if (!pRow || !canSeePursuit(user, { createdBy: pRow.created_by, owner: pRow.owner })) {
        errors.pursuitId = "Pick an existing pursuit.";
      }
    }
    values.pursuitId = pursuitId;
  }

  const platform = take("platform");
  if (platform !== undefined) {
    if (!platform) errors.platform = "Platform is required.";
    else if (platform.length > 120) errors.platform = "Keep platform under 120 characters.";
    values.platform = platform;
  }

  const cocom = take("cocom");
  if (cocom !== undefined) {
    const v = cocom || "Other";
    if (!(COCOMS as readonly string[]).includes(v)) errors.cocom = `Choose one of: ${COCOMS.join(", ")}.`;
    values.cocom = v;
  }

  const startDate = take("startDate");
  if (startDate !== undefined) {
    if (!startDate) errors.startDate = "Start date is required.";
    else if (!isDate(startDate)) errors.startDate = "Enter a valid start date (YYYY-MM-DD).";
    values.startDate = startDate;
  }

  const endDate = take("endDate");
  if (endDate !== undefined) {
    if (!endDate) errors.endDate = "End date is required.";
    else if (!isDate(endDate)) errors.endDate = "Enter a valid end date (YYYY-MM-DD).";
    values.endDate = endDate;
  }

  if (values.startDate && values.endDate && !errors.startDate && !errors.endDate && values.endDate < values.startDate) {
    errors.endDate = "End date must be on or after the start date.";
  }

  const status = take("status");
  if (status !== undefined) {
    const v = status || "Planned";
    if (!(ROADMAP_STATUSES as readonly string[]).includes(v)) errors.status = `Choose one of: ${ROADMAP_STATUSES.join(", ")}.`;
    values.status = v;
  }

  const notes = take("notes");
  if (notes !== undefined) {
    if (notes.length > 2000) errors.notes = "Keep notes under 2,000 characters.";
    values.notes = notes;
  }

  return { values, errors };
}

export function registerRoadmapRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const bad = (reply: any, fields: Record<string, string>) =>
    reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });

  app.get("/api/roadmap", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view records.");
    const q = (req.query || {}) as Record<string, unknown>;
    const rawScope = String(q.scope || "company").trim().toLowerCase();
    if (rawScope !== "company" && rawScope !== "mine") {
      return reply.code(400).send({ error: "Scope must be company or mine." });
    }
    const cocom = String(q.cocom || "").trim();
    if (cocom && !(COCOMS as readonly string[]).includes(cocom)) {
      return reply.code(400).send({ error: `Unknown COCOM. Choose one of: ${COCOMS.join(", ")}.` });
    }
    const platform = String(q.platform || "").trim();
    const items = listRoadmap(db, { scope: rawScope, userId: req.user!.id, user: req.user!, cocom, platform });
    return {
      scope: rawScope,
      cocoms: [...COCOMS],
      statuses: [...ROADMAP_STATUSES],
      canEditCompany: can.editRoadmap(req.user!),
      canEditMine: can.create(req.user!),
      items
    };
  });

  app.post("/api/roadmap", pre, async (req, reply) => {
    const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const rawScope = String(body.scope || "company").trim().toLowerCase();
    if (rawScope !== "company" && rawScope !== "mine") {
      return reply.code(400).send({ error: "Scope must be company or mine." });
    }
    if (rawScope === "company") {
      if (!can.editRoadmap(req.user!)) return deny(reply, "Your role cannot edit the company roadmap.");
    } else {
      if (!can.create(req.user!)) return deny(reply, "Your role cannot add roadmap items.");
    }

    const { values, errors } = cleanRoadmapItem(db, body, false, req.user!);
    if (Object.keys(errors).length) return bad(reply, errors);

    const id = newId("rm");
    const ownerUserId = rawScope === "mine" ? req.user!.id : null;
    db.transaction(() => {
      db.prepare(`INSERT INTO roadmap_items (id, pursuit_id, platform, cocom, start_date, end_date, status, notes, owner_user_id, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, values.pursuitId || "", values.platform, values.cocom, values.startDate, values.endDate, values.status, values.notes || "", ownerUserId, req.user!.id);
      logActivity(db, actorOf(req), "create", "roadmap", id,
        `Added ${rawScope === "mine" ? "personal " : ""}roadmap item "${values.platform}" (${values.cocom})`,
        { ...values, scope: rawScope });
    })();
    return reply.code(201).send(getRoadmapItem(db, id, req.user!));
  });

  app.put("/api/roadmap/:id", pre, async (req, reply) => {
    const id = String((req.params as any).id || "");
    const before = getRoadmapItem(db, id);
    if (!before) {
      // Capability check first so Viewers always get 403 even on missing ids.
      if (!can.editRoadmap(req.user!) && !can.edit(req.user!, { createdBy: req.user!.id })) {
        return deny(reply, "Your role cannot edit roadmap items.");
      }
      return reply.code(404).send({ error: "Not found." });
    }
    if (before.ownerUserId == null) {
      if (!can.editRoadmap(req.user!)) return deny(reply, "Your role cannot edit the company roadmap.");
    } else {
      if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit roadmap items.");
      if (before.ownerUserId !== req.user!.id) return reply.code(404).send({ error: "Not found." });
    }

    const { values, errors } = cleanRoadmapItem(db, req.body, true, req.user!);
    // The link to a pursuit this person cannot see is sent to them blank, so a blank sent back must not clear it.
    if (values.pursuitId === "" && before.pursuitId && !getRoadmapItem(db, id, req.user!)!.pursuitId) delete values.pursuitId;
    const merged = { ...before, ...values };
    if (!errors.startDate && !errors.endDate && merged.startDate && merged.endDate && merged.endDate < merged.startDate) {
      errors.endDate = "End date must be on or after the start date.";
    }
    if (Object.keys(errors).length) return bad(reply, errors);

    const changes = diff(before as unknown as Record<string, unknown>, merged as unknown as Record<string, unknown>, RM_FIELDS);
    if (!Object.keys(changes).length) return getRoadmapItem(db, id, req.user!);

    db.transaction(() => {
      db.prepare(`UPDATE roadmap_items SET pursuit_id = ?, platform = ?, cocom = ?, start_date = ?, end_date = ?, status = ?, notes = ?,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
        .run(merged.pursuitId, merged.platform, merged.cocom, merged.startDate, merged.endDate, merged.status, merged.notes, id);
      logActivity(db, actorOf(req), "edit", "roadmap", id,
        `Edited ${before.scope === "mine" ? "personal " : ""}roadmap item "${merged.platform}" (${merged.cocom}): ${Object.keys(changes).join(", ")}`,
        changes);
    })();
    return getRoadmapItem(db, id, req.user!);
  });

  app.delete("/api/roadmap/:id", pre, async (req, reply) => {
    const id = String((req.params as any).id || "");
    const before = getRoadmapItem(db, id);
    if (!before) {
      if (!can.editRoadmap(req.user!) && !can.delete(req.user!, { createdBy: req.user!.id })) {
        return deny(reply, "Your role cannot delete roadmap items.");
      }
      return reply.code(404).send({ error: "Not found." });
    }
    if (before.ownerUserId == null) {
      if (!can.editRoadmap(req.user!)) return deny(reply, "Your role cannot edit the company roadmap.");
    } else {
      if (!can.delete(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot delete roadmap items.");
      if (before.ownerUserId !== req.user!.id) return reply.code(404).send({ error: "Not found." });
    }

    db.transaction(() => {
      db.prepare("DELETE FROM roadmap_items WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "roadmap", id,
        `Deleted ${before.scope === "mine" ? "personal " : ""}roadmap item "${before.platform}" (${before.cocom})`,
        Object.fromEntries(RM_FIELDS.map(k => [k, (before as any)[k]])));
    })();
    return { ok: true };
  });
}
