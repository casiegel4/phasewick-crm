// Custom Home dashboards: many per person, private unless shared. A layout holds widget choices only (types, widths,
// filters), never record data, so whoever opens a shared dashboard sees numbers drawn from what their own role may see.
// Someone else's private dashboard is a 404 for everyone, Admins included. Viewers may keep their own (preferences, not records).
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";
import { can, newId } from "./records.js";

export const DASHBOARD_BASES = ["today", "pipeline", "financials", "leadership"] as const;
export const MAX_DASHBOARDS = 30;
export const MAX_WIDGETS = 30;
export const MAX_DASHBOARD_NAME = 60;
const MAX_LAYOUT_BYTES = 16 * 1024;
const WIDTHS = [3, 4, 6, 8, 12];
const WIDGET_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** Every widget type and the narrowest width (of 12 columns) it can be drawn at. */
const WIDGETS: ReadonlyMap<string, number> = new Map([
  ["numbers", 12],
  ...["kpi-open", "kpi-value", "kpi-weighted", "kpi-due30", "kpi-urgent", "kpi-followups", "kpi-winrate", "kpi-avgmatch"].map(t => [t, 3] as [string, number]),
  ...["funnel", "value-quarter", "value-fy", "due-weeks", "agency-bars", "role-share", "added-closed", "history",
    "today", "best", "activity", "next-weeks", "by-owner", "by-client", "agreements", "weighted-hero", "contracts-ending", "custom"].map(t => [t, 6] as [string, number]),
  ["largest", 8], ["roadmap", 8]
]);
const SHOW = ["weighted", "value", "count"], SPLIT = ["stage", "owner", "agency", "quarter", "role", "none"];
const AS = ["bars", "columns", "table", "groups", "number"], ONLY = ["all", "prime", "sub"];
const PERIODS = ["fy", "nextfy", "fq", "90d"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = (list: readonly unknown[], v: unknown) => list.includes(v);
const unknownKey = (o: Record<string, unknown>, known: string[]) => Object.keys(o).find(k => !known.includes(k));

function optsProblem(type: string, o: unknown): string | null {
  if (type !== "custom" && type !== "history") return o === undefined ? null : `A ${type} widget takes no options.`;
  if (type === "history" && o === undefined) return null;
  if (!isObj(o)) return `The ${type} widget's options must be an object.`;
  if (type === "history") {
    if (unknownKey(o, ["show", "days"])) return "The history widget has an unknown option.";
    if (o.show !== undefined && !oneOf(["both", ...SHOW], o.show)) return "The history widget shows both, weighted, value or count.";
    if (o.days !== undefined && !oneOf([30, 90, 365], o.days)) return "The history widget covers 30, 90 or 365 days.";
    return null;
  }
  if (unknownKey(o, ["title", "show", "split", "as", "only"])) return "The custom widget has an unknown option.";
  if (typeof o.title !== "string" || !o.title.trim() || o.title.length > 60) return "Give the custom widget a title of up to 60 characters.";
  if (!oneOf(SHOW, o.show) || !oneOf(SPLIT, o.split) || !oneOf(AS, o.as) || !oneOf(ONLY, o.only)) return "The custom widget has an option that is not allowed.";
  if ((o.as === "number") !== (o.split === "none")) return "A single number has no split, and every other form needs one.";
  return null;
}

/** Checks a dashboard layout (object or JSON text): known keys, types, widths and options only. */
export function validateDashboardLayout(raw: unknown): { json: string } | { error: string } {
  let v = raw;
  if (typeof v === "string") {
    if (v.length > MAX_LAYOUT_BYTES) return { error: "This dashboard is too large to save." };
    try { v = JSON.parse(v); } catch { return { error: "The dashboard layout must be valid JSON." }; }
  }
  if (!isObj(v)) return { error: "The dashboard layout must be an object." };
  if (unknownKey(v, ["widgets", "filters"])) return { error: "The dashboard layout has an unknown key." };
  if (!Array.isArray(v.widgets)) return { error: "The dashboard layout needs a list of widgets." };
  if (v.widgets.length > MAX_WIDGETS) return { error: `A dashboard can have at most ${MAX_WIDGETS} widgets.` };
  const ids = new Set<string>();
  for (const w of v.widgets as unknown[]) {
    if (!isObj(w) || unknownKey(w, ["id", "type", "w", "opts"])) return { error: "A widget has an unknown key." };
    if (typeof w.id !== "string" || !WIDGET_ID.test(w.id)) return { error: "A widget has an id that is not allowed." };
    if (ids.has(w.id)) return { error: "Two widgets have the same id." };
    ids.add(w.id);
    const known = typeof w.type === "string" ? WIDGETS.get(w.type) : undefined;
    if (known === undefined) return { error: "Unknown widget type." };
    const problem = optsProblem(w.type as string, w.opts);
    if (problem) return { error: problem };
    const min = w.type === "custom" && (w.opts as Record<string, unknown>).as === "number" ? 3 : known;
    if (!oneOf(WIDTHS, w.w) || (w.w as number) < min) return { error: `A ${w.type as string} widget cannot be that width.` };
  }
  if (v.filters !== undefined) {
    const f = v.filters;
    if (!isObj(f) || unknownKey(f, ["owner", "role", "period", "client"])) return { error: "The dashboard has an unknown filter." };
    if (f.owner !== undefined && (typeof f.owner !== "string" || !f.owner || f.owner.length > 64)) return { error: "The owner filter is not valid." };
    if (f.role !== undefined && !oneOf(["Prime", "Sub"], f.role)) return { error: "The role filter must be Prime or Sub." };
    if (f.period !== undefined && !oneOf(PERIODS, f.period)) return { error: "The period filter is not valid." };
    if (f.client !== undefined && (typeof f.client !== "string" || !/^\d{1,15}$/.test(f.client))) return { error: "The client filter is not valid." };
  }
  const json = JSON.stringify(v);
  if (new TextEncoder().encode(json).length > MAX_LAYOUT_BYTES) return { error: "This dashboard is too large to save." };
  return { json };
}

/** Why a stored dashboards row (from a backup file) is not acceptable, or null. */
export function dashboardRowProblem(row: Record<string, unknown>): string | null {
  if (!Number.isInteger(row.user_id) || (row.user_id as number) <= 0) return "has an invalid user_id.";
  if (typeof row.name !== "string" || !row.name.trim() || row.name.length > MAX_DASHBOARD_NAME) return "has a dashboard name the app would not accept.";
  if (row.base !== undefined && row.base !== "" && !oneOf(DASHBOARD_BASES, row.base)) return "has an unknown dashboard base.";
  if (typeof row.layout_json !== "string" || "error" in validateDashboardLayout(row.layout_json)) return "has invalid layout_json.";
  for (const k of ["shared", "hidden"]) if (row[k] !== undefined && row[k] !== 0 && row[k] !== 1) return `has a ${k} flag that is not 0 or 1.`;
  if (row.hidden === 1 && row.base === "today") return "hides the Today dashboard, which always stays.";
  if (row.position !== undefined && (typeof row.position !== "number" || !Number.isFinite(row.position))) return "has an invalid position.";
  return null;
}

interface Row { id: string; user_id: number; name: string; base: string; layout_json: string; shared: number; hidden: number; position: number; updated_at: string; owner_name?: string }
const shape = (r: Row) => ({ id: r.id, name: r.name, base: r.base, layout: JSON.parse(r.layout_json), shared: !!r.shared, hidden: !!r.hidden, position: r.position, updatedAt: r.updated_at });
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const HIDE_TODAY = "The Today dashboard always stays on Home.";
const BASE_TAKEN = "You already have your own version of that dashboard.";

type Values = { name?: string; base?: string; json?: string; shared?: number; hidden?: number; position?: number };
function clean(body: unknown, keys: string[]): { values: Values } | { error: string } {
  if (!isObj(body)) return { error: "Send the dashboard as an object." };
  if (unknownKey(body, keys)) return { error: "Unknown dashboard setting." };
  const out: Values = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return { error: "Give the dashboard a name." };
    if (name.length > MAX_DASHBOARD_NAME) return { error: `Keep the name under ${MAX_DASHBOARD_NAME + 1} characters.` };
    out.name = name;
  }
  if (body.base !== undefined) {
    if (body.base !== "" && !oneOf(DASHBOARD_BASES, body.base)) return { error: "Unknown ready-made dashboard." };
    out.base = body.base as string;
  }
  if (body.layout !== undefined) {
    const l = validateDashboardLayout(body.layout);
    if ("error" in l) return l;
    out.json = l.json;
  }
  for (const k of ["shared", "hidden"] as const) if (body[k] !== undefined) {
    if (typeof body[k] !== "boolean") return { error: `${k} must be true or false.` };
    out[k] = body[k] ? 1 : 0;
  }
  if (body.position !== undefined) {
    if (typeof body.position !== "number" || !Number.isFinite(body.position)) return { error: "position must be a number." };
    out.position = body.position;
  }
  return { values: out };
}

export function registerDashboardRoutes(app: FastifyInstance, db: DB, { requireUser, deny }: Pick<Helpers, "requireUser" | "deny">) {
  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, error: string, code = 400) => reply.code(code).send({ error });
  const missing = (reply: FastifyReply) => bad(reply, "Not found.", 404);
  const noRead = (reply: FastifyReply) => deny(reply, "Your role cannot view records.");
  const idOf = (req: { params: unknown }) => String((req.params as { id?: string }).id ?? "");
  const own = (user: number, id: string) => db.prepare("SELECT * FROM dashboards WHERE id = ? AND user_id = ?").get(id, user) as Row | undefined;
  /** A dashboard `user` may open: their own, or one a teammate shared. */
  const readable = (user: number, id: string) => db.prepare(
    "SELECT d.*, u.name AS owner_name FROM dashboards d JOIN users u ON u.id = d.user_id WHERE d.id = ? AND (d.user_id = ? OR d.shared = 1)").get(id, user) as Row | undefined;
  const full = (user: number) => (db.prepare("SELECT COUNT(*) n FROM dashboards WHERE user_id = ?").get(user) as { n: number }).n >= MAX_DASHBOARDS;
  const FULL = `You can keep up to ${MAX_DASHBOARDS} dashboards. Delete one to add another.`;
  const add = (user: number, v: { name: string; json: string; base?: string; shared?: number; hidden?: number }) => {
    const id = newId("db");
    const { p } = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM dashboards WHERE user_id = ?").get(user) as { p: number };
    db.prepare("INSERT INTO dashboards (id, user_id, name, base, layout_json, shared, hidden, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, user, v.name, v.base ?? "", v.json, v.shared ?? 0, v.hidden ?? 0, p);
    return shape(own(user, id)!);
  };

  app.get("/api/dashboards", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    return { items: (db.prepare("SELECT * FROM dashboards WHERE user_id = ? ORDER BY position, created_at, id").all(req.user!.id) as Row[]).map(shape) };
  });

  app.get("/api/dashboards/shared", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    const rows = db.prepare("SELECT d.*, u.name AS owner_name FROM dashboards d JOIN users u ON u.id = d.user_id WHERE d.shared = 1 ORDER BY d.updated_at DESC, d.id").all() as Row[];
    return { items: rows.map(r => {
      const types = (JSON.parse(r.layout_json).widgets as { type: string }[]).map(w => w.type);
      return { id: r.id, name: r.name, ownerName: r.owner_name, mine: r.user_id === req.user!.id, widgets: types.length, types, updatedAt: r.updated_at };
    }) };
  });

  app.get("/api/dashboards/:id", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    const r = readable(req.user!.id, idOf(req));
    if (!r) return missing(reply);
    return r.user_id === req.user!.id ? shape(r) : { ...shape(r), ownerName: r.owner_name, mine: false };
  });

  app.post("/api/dashboards", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    const c = clean(req.body, ["name", "base", "layout", "shared", "hidden"]);
    if ("error" in c) return bad(reply, c.error);
    const v = c.values, user = req.user!.id;
    if (v.name === undefined) return bad(reply, "Give the dashboard a name.");
    if (v.json === undefined) return bad(reply, "The dashboard layout must be an object.");
    if (v.hidden && v.base === "today") return bad(reply, HIDE_TODAY);
    if (v.base && db.prepare("SELECT 1 FROM dashboards WHERE user_id = ? AND base = ?").get(user, v.base)) return bad(reply, BASE_TAKEN, 409);
    if (full(user)) return bad(reply, FULL);
    return reply.code(201).send(add(user, { ...v, name: v.name, json: v.json }));
  });

  app.put("/api/dashboards/:id", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    const user = req.user!.id, before = own(user, idOf(req));
    if (!before) return missing(reply);
    const c = clean(req.body, ["name", "layout", "shared", "hidden", "position"]);
    if ("error" in c) return bad(reply, c.error);
    const v = c.values;
    if (v.hidden && before.base === "today") return bad(reply, HIDE_TODAY);
    db.prepare(`UPDATE dashboards SET name = ?, layout_json = ?, shared = ?, hidden = ?, position = ?, updated_at = ${NOW} WHERE id = ? AND user_id = ?`)
      .run(v.name ?? before.name, v.json ?? before.layout_json, v.shared ?? before.shared, v.hidden ?? before.hidden, v.position ?? before.position, before.id, user);
    return shape(own(user, before.id)!);
  });

  app.delete("/api/dashboards/:id", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    if (!db.prepare("DELETE FROM dashboards WHERE id = ? AND user_id = ?").run(idOf(req), req.user!.id).changes) return missing(reply);
    return { ok: true };
  });

  app.post("/api/dashboards/:id/copy", pre, async (req, reply) => {
    if (!can.read(req.user!)) return noRead(reply);
    const src = readable(req.user!.id, idOf(req));
    if (!src) return missing(reply);
    const c = clean(req.body ?? {}, ["name"]);
    if ("error" in c) return bad(reply, c.error);
    if (full(req.user!.id)) return bad(reply, FULL);
    return reply.code(201).send(add(req.user!.id, { name: c.values.name ?? src.name, json: src.layout_json }));
  });
}
