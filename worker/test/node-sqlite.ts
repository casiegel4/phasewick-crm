// Node-only SQL executors over in-memory better-sqlite3, for running the Worker HTTP layer in tests.
import Database from "better-sqlite3";
import type { DoStorageLike, Row, SqlCursorLike, SqlExecutor } from "../src/sqlite-shim.js";

const cursor = (rows: Row[]): SqlCursorLike & { one(): Row; raw(): unknown[][]; columnNames: string[] } => ({
  toArray: () => rows,
  one: () => {
    if (rows.length !== 1) throw new Error(`Expected exactly one result from SQL query, but got ${rows.length}.`);
    return rows[0];
  },
  raw: () => rows.map(r => Object.values(r)),
  columnNames: rows[0] ? Object.keys(rows[0]) : []
});

/** Durable Object SQLite caps LIKE patterns at 50 bytes (SQLITE_LIMIT_LIKE_PATTERN_LENGTH); better-sqlite3 allows 50,000. */
export const DO_LIKE_PATTERN_LIMIT = 50;
const likeRef = new Database(":memory:");
const like2 = likeRef.prepare("SELECT ? LIKE ?").pluck();
const like3 = likeRef.prepare("SELECT ? LIKE ? ESCAPE ?").pluck();
const checkPattern = (pattern: unknown) => {
  if (pattern != null && Buffer.byteLength(String(pattern)) > DO_LIKE_PATTERN_LIMIT) throw new Error("LIKE or GLOB pattern too complex: SQLITE_ERROR");
};

function capLikePatterns(db: Database.Database) {
  db.function("like", { deterministic: true }, (pattern: unknown, value: unknown) => {
    checkPattern(pattern);
    return pattern == null || value == null ? null : like2.get(value, pattern);
  });
  db.function("like", { deterministic: true }, (pattern: unknown, value: unknown, escape: unknown) => {
    checkPattern(pattern);
    return pattern == null || value == null || escape == null ? null : like3.get(value, pattern, escape);
  });
}

function execOn(db: Database.Database, cache: Map<string, Database.Statement>, sql: string, bindings: unknown[]) {
  let stmt = cache.get(sql);
  if (!stmt) {
    try { stmt = db.prepare(sql); } catch (e: any) {
      if (/more than one statement/.test(String(e?.message)) && !bindings.length) { db.exec(sql); return cursor([]); }
      throw e;
    }
    cache.set(sql, stmt);
  }
  if (stmt.reader) return cursor(stmt.all(...bindings) as Row[]);
  stmt.run(...bindings);
  return cursor([]);
}

/** Plain executor: better-sqlite3 behind the SqlExecutor interface. */
export function betterSqliteExecutor(db = new Database(":memory:")): SqlExecutor & { raw: Database.Database } {
  db.pragma("foreign_keys = ON");
  capLikePatterns(db);
  const cache = new Map<string, Database.Statement>();
  return { raw: db, exec: (sql, ...b) => execOn(db, cache, sql, b), transactionSync: fn => db.transaction(fn)() };
}

/**
 * Mimics Durable Object storage (ctx.storage.sql.exec + transactionSync) on better-sqlite3, including its refusals:
 * no BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements, no changing PRAGMA foreign_keys (DO SQLite keeps it ON) and no LIKE pattern over 50 bytes.
 */
/** Convert Buffer BLOB cells to ArrayBuffer the way real Durable Object SQL returns them. */
const rowAsDo = (row: Row): Row => {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (Buffer.isBuffer(v)) {
      const copy = new ArrayBuffer(v.byteLength);
      new Uint8Array(copy).set(v);
      out[k] = copy;
    } else {
      out[k] = v;
    }
  }
  return out;
};

export function fakeDurableObjectStorage(db = new Database(":memory:")): DoStorageLike & { raw: Database.Database; calls: number } {
  db.pragma("foreign_keys = ON");
  capLikePatterns(db);
  const cache = new Map<string, Database.Statement>();
  const forbidden = /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b|PRAGMA\s+foreign_keys\s*=/i;
  const storage = {
    raw: db,
    calls: 0,
    sql: {
      exec(query: string, ...bindings: unknown[]) {
        storage.calls++;
        if (forbidden.test(query)) throw new Error(`not authorized: use ctx.storage.transactionSync() (${query.trim().split(/\s+/)[0]})`);
        const forSqlite: unknown[] = [];
        for (const b of bindings) {
          if (b !== null && !["string", "number", "bigint"].includes(typeof b) && !(b instanceof ArrayBuffer)) {
            throw new TypeError(`Unsupported binding type: ${typeof b}`);
          }
          // Real DO accepts ArrayBuffer; better-sqlite3 needs Buffer.
          forSqlite.push(b instanceof ArrayBuffer ? Buffer.from(b) : b);
        }
        const result = execOn(db, cache, query, forSqlite);
        const rows = result.toArray().map(rowAsDo);
        return cursor(rows);
      }
    },
    transactionSync<T>(fn: () => T): T {
      if (db.inTransaction) throw new Error("transactionSync cannot be nested in this fake");
      return db.transaction(fn)();
    }
  };
  return storage;
}
