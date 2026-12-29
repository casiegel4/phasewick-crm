// Contracts and their task orders, each contract under a pursuit and/or a partner. Same role rules as other records:
// create needs `create`; editing or deleting a contract, and adding, editing or deleting one of its task orders, needs
// `edit` or `delete` on the contract (Members: only contracts they added). Viewers get 403 from the app's write hook.
// Shared by app/src/app.ts and the Worker.
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import { diff, logActivity } from "./activity.js";
import { can, newId, ownPursuitSql, type SessionUser } from "./records.js";
import { mayLinkPursuit, type Helpers } from "./features.js";

export const CONTRACT_STATUSES = ["Pending award", "Active", "Option period", "Completed", "Terminated"];
export const MAX_TASK_ORDERS = 200;
const CT_FIELDS = ["number", "vehicle", "value", "popStart", "popEnd", "status", "pursuit", "partner", "notes"];
const TO_FIELDS = ["number", "title", "value", "startDate", "endDate"];
const LINKS = [["pursuit", "pursuits", "pursuit"], ["partner", "partners", "partner"]] as const;
const MAX_VALUE = 1e12;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

const realDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;

export type TaskOrder = { id: string; contractId: string; number: string; title: string; value: number | null; startDate: string; endDate: string; createdBy: number | null; createdAt: string; updatedAt: string };
export type Contract = { id: string; number: string; vehicle: string; value: number | null; popStart: string; popEnd: string; status: string; pursuit: string; partner: string; notes: string;
  createdBy: number | null; createdAt: string; updatedAt: string; taskOrders: TaskOrder[] };

const fromTaskOrder = (r: any): TaskOrder => ({ id: r.id, contractId: r.contract_id, number: r.number, title: r.title, value: r.value ?? null, startDate: r.start_date, endDate: r.end_date,
  createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at });
const fromContract = (r: any, orders: any[]): Contract => ({ id: r.id, number: r.number, vehicle: r.vehicle, value: r.value ?? null, popStart: r.pop_start, popEnd: r.pop_end, status: r.status,
  pursuit: r.pursuit, partner: r.partner, notes: r.notes, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
  taskOrders: orders.map(fromTaskOrder) });

const ordersOf = (db: DB, id: string) => db.prepare("SELECT * FROM task_orders WHERE contract_id = ? ORDER BY start_date, number, id").all(id) as any[];
export const getContract = (db: DB, id: string): Contract | null => {
  const r = db.prepare("SELECT * FROM contracts WHERE id = ?").get(id);
  return r ? fromContract(r, ordersOf(db, id)) : null;
};
/** Every contract with its task orders, latest end date first. */
export function listContracts(db: DB): Contract[] {
  const byContract = new Map<string, any[]>();
  for (const o of db.prepare("SELECT * FROM task_orders ORDER BY start_date, number, id").all() as any[]) {
    if (!byContract.has(o.contract_id)) byContract.set(o.contract_id, []);
    byContract.get(o.contract_id)!.push(o);
  }
  return (db.prepare("SELECT * FROM contracts ORDER BY pop_end DESC, number, id").all() as any[]).map(r => fromContract(r, byContract.get(r.id) || []));
}

/** A dollar amount: a finite number or numeric text ("1,250,000.50"), 0 to 1e12, kept to cents. Empty is null. */
function money(v: unknown): { value: number | null } | { error: string } {
  if (v == null || v === "") return { value: null };
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\$?\s*[\d,]*\.?\d+\s*$/.test(v) ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > MAX_VALUE) return { error: "Enter an amount from 0 to 1,000,000,000,000." };
  return { value: Math.round(n * 100) / 100 };
}

function dates(values: Record<string, any>, errors: Record<string, string>, src: any, partial: boolean, [startKey, endKey]: [string, string], before?: Record<string, any>) {
  for (const k of [startKey, endKey]) {
    if (partial && !(k in src)) continue;
    const v = src[k] == null ? "" : String(src[k]).trim();
    if (v && !realDate(v)) errors[k] = "Enter a valid date (YYYY-MM-DD).";
    values[k] = v;
  }
  const start = values[startKey] ?? before?.[startKey] ?? "", end = values[endKey] ?? before?.[endKey] ?? "";
  if (!errors[startKey] && !errors[endKey] && start && end && end < start) errors[endKey] = "The end date cannot be before the start date.";
}

const text = (values: Record<string, any>, errors: Record<string, string>, src: any, partial: boolean, key: string, max: number, required = "") => {
  if (partial && !(key in src)) return;
  if (src[key] != null && typeof src[key] !== "string" && typeof src[key] !== "number") { errors[key] = "Must be text."; return; }
  const v = String(src[key] ?? "").trim();
  if (required && !v) errors[key] = required;
  else if (v.length > max) errors[key] = `Keep it under ${max} characters.`;
  values[key] = v;
};

export function cleanContract(db: DB, input: unknown, partial: boolean, before?: Contract) {
  const src: any = input && typeof input === "object" ? input : {};
  const values: Record<string, any> = {}, errors: Record<string, string> = {};
  text(values, errors, src, partial, "number", 60, "Enter the contract number.");
  text(values, errors, src, partial, "vehicle", 160);
  text(values, errors, src, partial, "notes", 2000);
  if (!partial || "value" in src) { const m = money(src.value); if ("error" in m) errors.value = m.error; else values.value = m.value; }
  if (!partial || "status" in src) {
    const s = String(src.status ?? "").trim() || "Active";
    if (!CONTRACT_STATUSES.includes(s)) errors.status = `Choose one of: ${CONTRACT_STATUSES.join(", ")}.`;
    values.status = s;
  }
  dates(values, errors, src, partial, ["popStart", "popEnd"], before);
  for (const [key, table, noun] of LINKS) {
    if (partial && !(key in src)) continue;
    const raw = src[key];
    const v = raw == null ? "" : typeof raw === "string" ? raw.trim() : null;
    if (v === null || v.length > 64 || (v && !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(v))) { errors[key] = `That ${noun} does not exist.`; continue; }
    values[key] = v;
  }
  const merged = { ...(before || {}), ...values };
  if (!errors.pursuit && !errors.partner && !merged.pursuit && !merged.partner) errors.pursuit = "Put the contract under a pursuit, a partner, or both.";
  return { values, errors };
}

export function cleanTaskOrder(input: unknown, partial: boolean, before?: TaskOrder) {
  const src: any = input && typeof input === "object" ? input : {};
  const values: Record<string, any> = {}, errors: Record<string, string> = {};
  text(values, errors, src, partial, "number", 60, "Enter the task order number.");
  text(values, errors, src, partial, "title", 200);
  if (!partial || "value" in src) { const m = money(src.value); if ("error" in m) errors.value = m.error; else values.value = m.value; }
  dates(values, errors, src, partial, ["startDate", "endDate"], before);
  return { values, errors };
}

const label = (c: { number: string }) => `contract "${c.number}"`;

/** Contracts `u` may see: all, or without viewTeam their own and those under one of their own pursuits. */
export function contractsFor(db: DB, u: SessionUser, rows: Contract[]): Contract[] {
  if (can.viewTeam(u)) return rows;
  const own = ownPursuitSql(u);
  const mine = new Set((db.prepare(`SELECT id FROM pursuits WHERE ${own.sql}`).all(...own.args) as { id: string }[]).map(r => r.id));
  return rows.filter(c => c.createdBy === u.id || (!!c.pursuit && mine.has(c.pursuit)));
}

export function registerContractRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, fields: Record<string, string>) => reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });
  const notFound = (reply: FastifyReply, what = "Contract") => reply.code(404).send({ error: `${what} not found.` });
  const visible = (u: SessionUser, id: string) => {
    const c = getContract(db, id);
    return c && contractsFor(db, u, [c])[0];
  };
  const modifyMsg = (u: SessionUser, cap: "edit" | "delete" = "edit") => (can[cap](u, { createdBy: u.id }) ? `Members can ${cap} only contracts they added.` : `Your role cannot ${cap} contracts.`);

  app.get("/api/contracts", pre, async req => {
    const q = (req.query || {}) as Record<string, unknown>;
    return contractsFor(db, req.user!, listContracts(db)).filter(c => LINKS.every(([k]) => !q[k] || c[k] === String(q[k])));
  });

  app.get("/api/contracts/:id", pre, async (req, reply) => {
    const c = visible(req.user!, (req.params as any).id);
    return c ?? notFound(reply);
  });

  app.post("/api/contracts", pre, async (req, reply) => {
    if (!can.create(req.user!)) return deny(reply, "Your role cannot add contracts.");
    const { values, errors } = cleanContract(db, req.body, false);
    if (!mayLinkPursuit(db, req.user!, values.pursuit)) errors.pursuit = "That pursuit does not exist.";
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("c");
    db.transaction(() => {
      db.prepare("INSERT INTO contracts (id, number, vehicle, value, pop_start, pop_end, status, pursuit, partner, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, values.number, values.vehicle, values.value, values.popStart, values.popEnd, values.status, values.pursuit, values.partner, values.notes, req.user!.id);
      logActivity(db, actorOf(req), "create", "contract", id, `Added ${label(values as any)}`, values);
    })();
    return reply.code(201).send(getContract(db, id));
  });

  app.put("/api/contracts/:id", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!));
    const before = visible(req.user!, id);
    if (!before || !can.edit(req.user!, before)) return notFound(reply);
    const { values, errors } = cleanContract(db, req.body, true, before);
    if (!mayLinkPursuit(db, req.user!, values.pursuit, before.pursuit)) errors.pursuit = "That pursuit does not exist.";
    if (Object.keys(errors).length) return bad(reply, errors);
    const merged = { ...before, ...values };
    const changes = diff(before, merged, CT_FIELDS);
    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare(`UPDATE contracts SET number = ?, vehicle = ?, value = ?, pop_start = ?, pop_end = ?, status = ?, pursuit = ?, partner = ?, notes = ?, updated_at = ${NOW} WHERE id = ?`)
        .run(merged.number, merged.vehicle, merged.value, merged.popStart, merged.popEnd, merged.status, merged.pursuit, merged.partner, merged.notes, id);
      logActivity(db, actorOf(req), "edit", "contract", id, `Edited ${label(merged)}: ${Object.keys(changes).join(", ")}`, changes);
    })();
    return getContract(db, id);
  });

  app.delete("/api/contracts/:id", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.delete(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!, "delete"));
    const before = visible(req.user!, id);
    if (!before || !can.delete(req.user!, before)) return notFound(reply);
    const n = before.taskOrders.length;
    db.transaction(() => {
      db.prepare("DELETE FROM task_orders WHERE contract_id = ?").run(id);
      db.prepare("DELETE FROM contracts WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "contract", id, `Deleted ${label(before)}${n ? ` and its ${n} task ${n === 1 ? "order" : "orders"}` : ""}`,
        { ...Object.fromEntries(CT_FIELDS.map(k => [k, (before as any)[k]])), taskOrders: before.taskOrders.map(o => Object.fromEntries(TO_FIELDS.map(k => [k, (o as any)[k]]))) });
    })();
    return { ok: true };
  });

  // ---------- task orders: part of their contract, so every write needs edit rights on the contract ----------
  const parent = (req: any, reply: FastifyReply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) { deny(reply, modifyMsg(req.user!)); return null; }
    const contract = visible(req.user, req.params.id);
    if (!contract || !can.edit(req.user!, contract)) { notFound(reply); return null; }
    return contract;
  };
  const orderOf = (contract: Contract, orderId: string) => contract.taskOrders.find(o => o.id === orderId);

  app.post("/api/contracts/:id/task-orders", pre, async (req, reply) => {
    const contract = parent(req, reply);
    if (!contract) return reply;
    if (contract.taskOrders.length >= MAX_TASK_ORDERS) return reply.code(400).send({ error: `A contract can have at most ${MAX_TASK_ORDERS} task orders.` });
    const { values, errors } = cleanTaskOrder(req.body, false);
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("t");
    db.transaction(() => {
      db.prepare("INSERT INTO task_orders (id, contract_id, number, title, value, start_date, end_date, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, contract.id, values.number, values.title, values.value, values.startDate, values.endDate, req.user!.id);
      db.prepare(`UPDATE contracts SET updated_at = ${NOW} WHERE id = ?`).run(contract.id);
      logActivity(db, actorOf(req), "create", "task_order", id, `Added task order "${values.number}" to ${label(contract)}`, { contractId: contract.id, ...values });
    })();
    return reply.code(201).send(getContract(db, contract.id));
  });

  app.put("/api/contracts/:id/task-orders/:orderId", pre, async (req, reply) => {
    const contract = parent(req, reply);
    if (!contract) return reply;
    const before = orderOf(contract, (req.params as any).orderId);
    if (!before) return notFound(reply, "Task order");
    const { values, errors } = cleanTaskOrder(req.body, true, before);
    if (Object.keys(errors).length) return bad(reply, errors);
    const merged = { ...before, ...values };
    const changes = diff(before, merged, TO_FIELDS);
    if (!Object.keys(changes).length) return contract;
    db.transaction(() => {
      db.prepare(`UPDATE task_orders SET number = ?, title = ?, value = ?, start_date = ?, end_date = ?, updated_at = ${NOW} WHERE id = ? AND contract_id = ?`)
        .run(merged.number, merged.title, merged.value, merged.startDate, merged.endDate, before.id, contract.id);
      db.prepare(`UPDATE contracts SET updated_at = ${NOW} WHERE id = ?`).run(contract.id);
      logActivity(db, actorOf(req), "edit", "task_order", before.id, `Edited task order "${merged.number}" on ${label(contract)}: ${Object.keys(changes).join(", ")}`, changes);
    })();
    return getContract(db, contract.id);
  });

  app.delete("/api/contracts/:id/task-orders/:orderId", pre, async (req, reply) => {
    const contract = parent(req, reply);
    if (!contract) return reply;
    const before = orderOf(contract, (req.params as any).orderId);
    if (!before) return notFound(reply, "Task order");
    db.transaction(() => {
      db.prepare("DELETE FROM task_orders WHERE id = ? AND contract_id = ?").run(before.id, contract.id);
      db.prepare(`UPDATE contracts SET updated_at = ${NOW} WHERE id = ?`).run(contract.id);
      logActivity(db, actorOf(req), "delete", "task_order", before.id, `Deleted task order "${before.number}" from ${label(contract)}`,
        { contractId: contract.id, ...Object.fromEntries(TO_FIELDS.map(k => [k, (before as any)[k]])) });
    })();
    return getContract(db, contract.id);
  });
}
