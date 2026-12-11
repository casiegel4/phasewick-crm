// Worker mirror of app/test/client-files.test.ts (incl. DO executor BLOB path).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { buildDocx } from "../../app/src/docx.js";
import {
  CLIENT_FILE_CHUNK_SIZE, CLIENT_FILE_MAX_BYTES, CLIENT_FILE_MAX_TOTAL_BYTES,
  sha256Hex, verifyClientFileContent
} from "../../app/src/client-files.js";

const flagsOn = { clientsEnabled: true, clientFilesEnabled: true } as const;

const b64 = (buf: Buffer | Uint8Array) => Buffer.from(buf).toString("base64");
const png1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

async function makeClient(a: Awaited<ReturnType<typeof login>>, name = "Files Co") {
  const res = await a.send("POST", "/api/clients", { name });
  assert.equal(res.statusCode, 201, res.body);
  return res.json() as { id: number; name: string };
}

async function uploadBuffer(
  a: Awaited<ReturnType<typeof login>>,
  clientId: number,
  filename: string,
  bytes: Buffer,
  folderId?: string | null,
  opts: { sha?: string; skipComplete?: boolean; badChunkSize?: boolean } = {}
) {
  const start = await a.send("POST", `/api/clients/${clientId}/files`, {
    filename,
    size: bytes.length,
    ...(folderId ? { folderId } : {})
  });
  if (start.statusCode !== 200) return { start, complete: null as any };
  const { fileId, chunkSize, chunkCount } = start.json();
  assert.equal(chunkSize, CLIENT_FILE_CHUNK_SIZE);
  for (let seq = 0; seq < chunkCount; seq++) {
    const from = seq * chunkSize;
    const slice = bytes.subarray(from, Math.min(bytes.length, from + chunkSize));
    const payload = opts.badChunkSize && seq === 0
      ? { data: b64(Buffer.concat([slice, Buffer.from([0])]) ) }
      : { data: b64(slice) };
    const put = await a.send("PUT", `/api/client-files/${fileId}/chunks/${seq}`, payload);
    if (put.statusCode !== 200) return { start, put, complete: null as any };
  }
  if (opts.skipComplete) return { start, complete: null as any, fileId };
  const sha = opts.sha ?? createHash("sha256").update(bytes).digest("hex");
  const complete = await a.send("POST", `/api/client-files/${fileId}/complete`, { sha256: sha });
  return { start, complete, fileId };
}

test("Worker CLIENT_FILES_ENABLED config flag", () => {
  assert.equal(loadConfig({}).clientFilesEnabled, false);
  assert.equal(loadConfig({ CLIENT_FILES_ENABLED: "1" }).clientFilesEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1", CLIENT_FILES_ENABLED: "1" }).clientFilesEnabled, true);
  const iqsigRaw = fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(iqsigRaw, /"CLIENTS_ENABLED"\s*:\s*"1"/); // iqsig turns client files on (see iqsig-clients-on.test.ts)
  assert.match(iqsigRaw, /"CLIENT_FILES_ENABLED"\s*:\s*"1"/);
  assert.doesNotMatch(iqsigRaw, /FINANCIALS_BY_CLIENT_ENABLED/);
  assert.match(iqsigRaw, /"keep_vars"\s*:\s*true/); // bare wrangler deploy must keep live SEED_* vars and secrets
});

test("Worker: migration 028 embedded and additive", () => {
  const sql = fs.readFileSync(new URL("../../app/migrations/028_client_files.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS client_files/i);
});

test("Worker: flag off routes 404; bootstrap omits clientFilesEnabled", async () => {
  const { app } = await setup({ clientsEnabled: true, clientFilesEnabled: false });
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("clientFilesEnabled" in boot, false);
  assert.equal((await a.get("/api/clients/1/files")).statusCode, 404);
  assert.equal((await a.send("POST", "/api/clients/1/files", { filename: "a.txt", size: 1 })).statusCode, 404);
});

test("Worker: upload/complete/list/download/preview + multi-chunk + BLOB roundtrip", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);

  assert.equal((await a.get("/api/bootstrap")).json().clientFilesEnabled, true);

  const txt = Buffer.from("hello worker files\n", "utf8");
  assert.equal((await uploadBuffer(a, client.id, "note.txt", txt)).complete.statusCode, 200);
  assert.equal((await uploadBuffer(a, client.id, "dot.png", png1x1)).complete.statusCode, 200);
  const { bytes: docxBytes } = buildDocx({ title: "W", sections: [{ heading: "A", paragraphs: ["B"] }] });
  assert.equal((await uploadBuffer(a, client.id, "brief.docx", Buffer.from(docxBytes))).complete.statusCode, 200);

  const big = Buffer.alloc(CLIENT_FILE_CHUNK_SIZE + 50, 0x62);
  const m = await uploadBuffer(a, client.id, "big.txt", big);
  assert.equal(m.start.json().chunkCount, 2);
  assert.equal(m.complete.statusCode, 200, m.complete.body);

  const list = (await a.get(`/api/clients/${client.id}/files`)).json();
  assert.equal(list.files.length, 4);
  const txtId = list.files.find((f: any) => f.filename === "note.txt").id;
  const dl = await a.get(`/api/client-files/${txtId}/download`);
  assert.equal(dl.statusCode, 200);
  assert.match(String(dl.headers["content-disposition"]), /attachment/);
  assert.equal(dl.headers["x-content-type-options"], "nosniff");
  assert.equal(Buffer.from(dl.rawPayload).toString("utf8"), "hello worker files\n");

  const pngId = list.files.find((f: any) => f.filename === "dot.png").id;
  const inline = await a.get(`/api/client-files/${pngId}/inline`);
  assert.equal(inline.statusCode, 200);
  assert.match(String(inline.headers["content-security-policy"]), /sandbox/);

  // Confirm chunks survived through sqlite-shim as BLOBs
  const n = Number((db.prepare("SELECT COUNT(*) n FROM client_file_chunks").get() as any).n);
  assert.ok(n >= 5);
});

test("Worker: bad magic 415, oversize 413, sha mismatch cleanup, Viewer 403", async () => {
  const { app, db } = await setup(flagsOn);
  await addUser(db, "v@example.com", "Viewer");
  const a = await login(app, ADMIN);
  const v = await login(app, "v@example.com");
  const client = await makeClient(a);

  const bad = await uploadBuffer(a, client.id, "fake.pdf", Buffer.from("%notpdf"));
  assert.equal(bad.complete.statusCode, 415);
  assert.equal((await a.send("POST", `/api/clients/${client.id}/files`, { filename: "huge.txt", size: CLIENT_FILE_MAX_BYTES + 1 })).statusCode, 413);

  const mismatch = await uploadBuffer(a, client.id, "m.txt", Buffer.from("xyz"), null, { sha: "0".repeat(64) });
  assert.equal(mismatch.complete.statusCode, 400);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files").get() as any).n), 0);

  const up = await uploadBuffer(a, client.id, "ok.txt", Buffer.from("ok"));
  assert.equal(up.complete.statusCode, 200);
  assert.equal((await v.get(`/api/clients/${client.id}/files`)).statusCode, 200);
  assert.equal((await v.send("POST", `/api/clients/${client.id}/folders`, { name: "X" })).statusCode, 403);
  assert.equal((await v.send("DELETE", `/api/client-files/${up.fileId}`)).statusCode, 403);
});

test("Worker: folders + client delete cleans files; backup roundtrip", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);
  const folder = (await a.send("POST", `/api/clients/${client.id}/folders`, { name: "Box" })).json();
  const up = await uploadBuffer(a, client.id, "keep.txt", Buffer.from("backup-me"), folder.id);
  assert.equal(up.complete.statusCode, 200);

  const exported = (await a.get("/api/backup/export")).json();
  assert.ok(exported.tables.client_files.some((r: any) => r.filename === "keep.txt"));
  assert.ok(exported.tables.client_file_chunks.length >= 1);

  assert.equal((await a.send("POST", "/api/backup/restore", { backup: exported, confirm: "RESTORE" })).statusCode, 200);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files WHERE status='ready'").get() as any).n), 1);

  const client2 = await makeClient(a, "To Delete");
  await uploadBuffer(a, client2.id, "gone.txt", Buffer.from("x"));
  assert.equal((await a.send("DELETE", `/api/clients/${client2.id}`)).statusCode, 200);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files WHERE client_id = ?").get(client2.id) as any).n), 0);
});

test("Worker: verify helpers", () => {
  assert.equal(verifyClientFileContent("txt", Buffer.from("hi")), null);
  assert.equal(verifyClientFileContent("png", png1x1), null);
  assert.equal(sha256Hex(Buffer.from("a")), createHash("sha256").update("a").digest("hex"));
  assert.equal(CLIENT_FILE_MAX_TOTAL_BYTES, 1024 * 1024 * 1024);
});

test("backup: past 20 MB of files the backup leaves files out, and a restore keeps the site's files", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const kept = await makeClient(a, "Kept Co");
  const gone = await makeClient(a, "Gone Co");
  const up = await uploadBuffer(a, kept.id, "keep.txt", Buffer.from("still-here", "utf8"));
  assert.equal(up.complete.statusCode, 200);
  // a large ready file (size only; no chunks needed) pushes the total past 20 MB
  db.prepare(
    `INSERT INTO client_files (id, client_id, folder_id, filename, mime, ext, size, content_hash, status, chunk_count, uploaded_by)
     VALUES ('cfilebig', ?, NULL, 'big.pdf', 'application/pdf', 'pdf', ?, 'h', 'ready', 0, 1)`
  ).run(kept.id, 21 * 1024 * 1024);

  const exported = (await a.get("/api/backup/export")).json();
  assert.equal(exported.tables.client_files, undefined);
  assert.equal(exported.tables.client_file_chunks, undefined);
  assert.equal(exported.clientFilesKeptOut.files, 2);
  assert.ok(exported.clientFilesKeptOut.bytes > 21 * 1024 * 1024);

  // a file on a client that is not in the backup goes when that client goes
  exported.tables.clients = exported.tables.clients.filter((c: any) => c.id !== gone.id);
  db.prepare(
    `INSERT INTO client_files (id, client_id, folder_id, filename, mime, ext, size, content_hash, status, chunk_count, uploaded_by)
     VALUES ('cfilegone', ?, NULL, 'gone.txt', 'text/plain', 'txt', 1, 'h', 'ready', 0, 1)`
  ).run(gone.id);

  const dry = await a.send("POST", "/api/backup/restore", { backup: exported, dryRun: true });
  assert.equal(dry.statusCode, 200, dry.body);
  assert.equal(dry.json().keepFiles, true);

  const restored = await a.send("POST", "/api/backup/restore", { backup: exported, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().keepFiles, true);
  const ids = (db.prepare("SELECT id FROM client_files ORDER BY id").all() as any[]).map(r => r.id);
  assert.ok(ids.includes("cfilebig"));
  assert.ok(!ids.includes("cfilegone"));
  const fileId = (db.prepare("SELECT id FROM client_files WHERE filename = 'keep.txt'").get() as any).id;
  const chunks = db.prepare("SELECT bytes FROM client_file_chunks WHERE file_id = ?").all(fileId) as any[];
  assert.equal(Buffer.concat(chunks.map(c => (Buffer.isBuffer(c.bytes) ? c.bytes : Buffer.from(c.bytes)))).toString("utf8"), "still-here");
});
