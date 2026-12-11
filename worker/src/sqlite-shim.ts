/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// The subset of the better-sqlite3 API the app uses, on top of a minimal synchronous SQL executor.
// In the Durable Object the executor is ctx.storage.sql + transactionSync; in Node tests it wraps better-sqlite3.
import type { DB } from "../../app/src/db.js";

export type Row = Record<string, unknown>;
export interface SqlCursorLike { toArray(): Row[] }

export interface SqlExecutor {
  /** Runs one statement with bindings, or several statements when no bindings are given. */
  exec(sql: string, ...bindings: unknown[]): SqlCursorLike;
  /** Runs fn atomically; rolls back if it throws. */
  transactionSync<T>(fn: () => T): T;
}

/** Durable Object storage, as far as the shim needs it (ctx.storage). */
export interface DoStorageLike {
  sql: { exec(query: string, ...bindings: unknown[]): SqlCursorLike };
  transactionSync<T>(fn: () => T): T;
}

/** DO SQL accepts string/number/bigint/null/ArrayBuffer only; Buffer/typed arrays must become exact ArrayBuffer copies. */
const asDoBinding = (v: unknown): unknown => {
  if (ArrayBuffer.isView(v)) {
    const view = v as ArrayBufferView;
    const copy = new ArrayBuffer(view.byteLength);
    new Uint8Array(copy).set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return copy;
  }
  return v;
};

export const durableObjectExecutor = (storage: DoStorageLike): SqlExecutor => ({
  exec: (sql, ...bindings) => storage.sql.exec(sql, ...bindings.map(asDoBinding)),
  transactionSync: fn => storage.transactionSync(fn)
});

export interface RunResult { changes: number; lastInsertRowid: number }

export interface ShimStatement {
  get(...args: unknown[]): Row | undefined;
  all(...args: unknown[]): Row[];
  run(...args: unknown[]): RunResult;
}

export interface ShimDb {
  prepare(sql: string): ShimStatement;
  exec(sql: string): ShimDb;
  transaction<A extends unknown[], T>(fn: (...args: A) => T): (...args: A) => T;
  pragma(_sql: string): undefined;
  close(): void;
  readonly inTransaction: boolean;
}

// better-sqlite3 refuses undefined; Durable Object SQL does too. null is what the app means in every case.
const bind = (args: unknown[]) => args.map(a => (a === undefined ? null : a));

export function createShimDb(executor: SqlExecutor): ShimDb {
  let depth = 0;
  const db: ShimDb = {
    prepare(sql) {
      return {
        get: (...args) => executor.exec(sql, ...bind(args)).toArray()[0],
        all: (...args) => executor.exec(sql, ...bind(args)).toArray(),
        run: (...args) => {
          executor.exec(sql, ...bind(args)).toArray();
          const r = executor.exec("SELECT changes() AS c, last_insert_rowid() AS id").toArray()[0];
          return { changes: Number(r.c), lastInsertRowid: Number(r.id) };
        }
      };
    },
    exec(sql) { executor.exec(sql).toArray(); return db; },
    // Nested transactions join the outer one (the app never relies on inner rollback).
    transaction: fn => (...args) => {
      if (depth > 0) return fn(...args);
      depth++;
      try { return executor.transactionSync(() => fn(...args)); } finally { depth--; }
    },
    pragma: () => undefined,
    close: () => {},
    get inTransaction() { return depth > 0; }
  };
  return db;
}

/** The app's modules are typed against better-sqlite3; the shim covers the part they call. */
export const asAppDb = (db: ShimDb): DB => db as unknown as DB;
