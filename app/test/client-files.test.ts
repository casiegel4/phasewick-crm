// Client files & folders (CLIENT_FILES_ENABLED + CLIENTS_ENABLED).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { buildDocx } from "../src/docx.js";
import {
  CLIENT_FILE_CHUNK_SIZE, CLIENT_FILE_MAX_BYTES, CLIENT_FILE_MAX_TOTAL_BYTES,
  sha256Hex, verifyClientFileContent
} from "../src/client-files.js";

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

test("CLIENT_FILES_ENABLED config: defaults false; requires CLIENTS_ENABLED; on in wrangler", () => {
  assert.equal(loadConfig({}).clientFilesEnabled, false);
  assert.equal(loadConfig({ CLIENT_FILES_ENABLED: "1" }).clientFilesEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1", CLIENT_FILES_ENABLED: "1" }).clientFilesEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1", CLIENT_FILES_ENABLED: "0" }).clientFilesEnabled, false);

  const iqsigRaw = fs.readFileSync(new URL("../../worker/wrangler.jsonc", import.meta.url), "utf8");
  assert.match(iqsigRaw, /"CLIENTS_ENABLED"\s*:\s*"1"/); // iqsig turns client files on (see iqsig-clients-on.test.ts)
  assert.match(iqsigRaw, /"CLIENT_FILES_ENABLED"\s*:\s*"1"/);
  assert.doesNotMatch(iqsigRaw, /FINANCIALS_BY_CLIENT_ENABLED/);
  assert.match(iqsigRaw, /"keep_vars"\s*:\s*true/); // bare wrangler deploy must keep live SEED_* vars and secrets
});

test("migration 028 is additive only", () => {
  const sql = fs.readFileSync(new URL("../migrations/028_client_files.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS client_folders/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS client_files/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS client_file_chunks/i);
});

test("flag off: routes 404 and bootstrap omits clientFilesEnabled", async () => {
  const { app } = await setup({ clientsEnabled: true, clientFilesEnabled: false });
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.clientsEnabled, true);
  assert.equal("clientFilesEnabled" in boot, false);

  assert.equal((await a.get("/api/clients/1/files")).statusCode, 404);
  assert.equal((await a.send("POST", "/api/clients/1/files", { filename: "a.txt", size: 1 })).statusCode, 404);
  assert.equal((await a.send("POST", "/api/clients/1/folders", { name: "X" })).statusCode, 404);
  assert.equal((await a.get("/api/client-files/x/download")).statusCode, 404);
  assert.equal((await a.get("/api/client-files/x/preview")).statusCode, 404);
  assert.equal((await a.get("/api/client-files/x/inline")).statusCode, 404);
});

test("clients off keeps bootstrap without clientFilesEnabled even if override tries", async () => {
  const { app } = await setup({ clientsEnabled: false, clientFilesEnabled: false });
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.clientsEnabled, false);
  assert.equal("clientFilesEnabled" in boot, false);
  assert.equal("clients" in boot, false);
});

test("upload/complete/list/download/preview roundtrip for txt, png, docx; multi-chunk", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.clientFilesEnabled, true);

  // txt
  const txt = Buffer.from("hello client files\n", "utf8");
  const t = await uploadBuffer(a, client.id, "note.txt", txt);
  assert.equal(t.complete.statusCode, 200, t.complete.body);

  // png
  const p = await uploadBuffer(a, client.id, "dot.png", png1x1);
  assert.equal(p.complete.statusCode, 200, p.complete.body);

  // docx
  const { bytes: docxBytes } = buildDocx({ title: "Client Doc", sections: [{ heading: "A", paragraphs: ["Body"] }] });
  const d = await uploadBuffer(a, client.id, "brief.docx", Buffer.from(docxBytes));
  assert.equal(d.complete.statusCode, 200, d.complete.body);

  // multi-chunk (>512 KiB)
  const big = Buffer.alloc(CLIENT_FILE_CHUNK_SIZE + 100, 0x61); // 'a' — valid UTF-8 txt
  const m = await uploadBuffer(a, client.id, "big.txt", big);
  assert.equal(m.start.json().chunkCount, 2);
  assert.equal(m.complete.statusCode, 200, m.complete.body);

  const list = (await a.get(`/api/clients/${client.id}/files`)).json();
  assert.equal(list.files.length, 4);
  assert.ok(list.limits.maxFileBytes === CLIENT_FILE_MAX_BYTES);
  assert.ok(list.limits.usedBytes >= txt.length + png1x1.length + docxBytes.length + big.length);

  const txtId = list.files.find((f: any) => f.filename === "note.txt").id;
  const dl = await a.get(`/api/client-files/${txtId}/download`);
  assert.equal(dl.statusCode, 200);
  assert.match(String(dl.headers["content-disposition"]), /attachment/);
  assert.equal(dl.headers["x-content-type-options"], "nosniff");
  assert.match(String(dl.headers["cache-control"]), /no-store/);
  assert.equal(dl.rawPayload.toString("utf8"), "hello client files\n");

  const prevTxt = (await a.get(`/api/client-files/${txtId}/preview`)).json();
  assert.equal(prevTxt.kind, "text");
  assert.match(prevTxt.text, /hello client files/);

  const pngId = list.files.find((f: any) => f.filename === "dot.png").id;
  const prevPng = (await a.get(`/api/client-files/${pngId}/preview`)).json();
  assert.equal(prevPng.kind, "image");
  assert.match(prevPng.src, new RegExp(`/api/client-files/${pngId}/inline`));

  const inline = await a.get(`/api/client-files/${pngId}/inline`);
  assert.equal(inline.statusCode, 200);
  assert.match(String(inline.headers["content-disposition"]), /inline/);
  assert.match(String(inline.headers["content-security-policy"]), /sandbox/);
  assert.equal(inline.headers["x-content-type-options"], "nosniff");

  const docxId = list.files.find((f: any) => f.filename === "brief.docx").id;
  const prevDoc = (await a.get(`/api/client-files/${docxId}/preview`)).json();
  assert.ok(Array.isArray(prevDoc.blocks) && prevDoc.blocks.length >= 1);

  // inline rejected for non-image
  assert.equal((await a.get(`/api/client-files/${txtId}/inline`)).statusCode, 404);

  // activity logged without content
  const acts = activity(db).filter((r: any) => r.entity === "client_file");
  assert.ok(acts.some((r: any) => /Uploaded file "note\.txt"/.test(r.summary)));
  assert.ok(acts.every((r: any) => !String(r.summary).includes("hello client")));
});

test("rejects bad magic, svg/html, oversize, quota, sha mismatch, wrong chunk size; purges stale", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);

  // svg / html
  assert.equal((await uploadBuffer(a, client.id, "x.svg", Buffer.from("<svg/>"))).start.statusCode, 415);
  assert.equal((await uploadBuffer(a, client.id, "x.html", Buffer.from("<html></html>"))).start.statusCode, 415);

  // bad magic (pdf extension, not pdf bytes)
  const bad = await uploadBuffer(a, client.id, "fake.pdf", Buffer.from("%notpdf"));
  assert.equal(bad.complete.statusCode, 415, bad.complete.body);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files").get() as any).n), 0);

  // size > 5 MiB
  const over = await a.send("POST", `/api/clients/${client.id}/files`, { filename: "huge.txt", size: CLIENT_FILE_MAX_BYTES + 1 });
  assert.equal(over.statusCode, 413);

  // wrong chunk size
  const okBytes = Buffer.from("abc", "utf8");
  const wrong = await uploadBuffer(a, client.id, "c.txt", okBytes, null, { badChunkSize: true });
  assert.equal(wrong.put?.statusCode, 400);
  // abandon the broken upload so the next checks start clean
  db.prepare("DELETE FROM client_file_chunks").run();
  db.prepare("DELETE FROM client_files").run();

  // sha mismatch cleans up
  const mismatch = await uploadBuffer(a, client.id, "m.txt", Buffer.from("xyz", "utf8"), null, { sha: "0".repeat(64) });
  assert.equal(mismatch.complete.statusCode, 400);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files").get() as any).n), 0);

  // total quota
  db.prepare(
    `INSERT INTO client_files (id, client_id, folder_id, filename, mime, ext, size, content_hash, status, chunk_count, uploaded_by)
     VALUES (?, ?, NULL, 'pad.txt', 'text/plain; charset=utf-8', 'txt', ?, ?, 'ready', 1, 1)`
  ).run("cfilequota", client.id, CLIENT_FILE_MAX_TOTAL_BYTES - 10, "a".repeat(64));
  const q = await a.send("POST", `/api/clients/${client.id}/files`, { filename: "more.txt", size: 100 });
  assert.equal(q.statusCode, 413);

  // stale uploading purge
  db.prepare("DELETE FROM client_files").run();
  db.prepare(
    `INSERT INTO client_files (id, client_id, folder_id, filename, mime, ext, size, content_hash, status, chunk_count, uploaded_by, created_at, updated_at)
     VALUES ('cfilestale', ?, NULL, 'old.txt', 'text/plain; charset=utf-8', 'txt', 3, '', 'uploading', 1, 1, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')`
  ).run(client.id);
  const fresh = await uploadBuffer(a, client.id, "new.txt", Buffer.from("hi\n", "utf8"));
  assert.equal(fresh.complete.statusCode, 200, fresh.complete.body);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files WHERE id = 'cfilestale'").get() as any).n), 0);
});

test("folders: create/rename/duplicate 409/delete nonempty 409/move file", async () => {
  const { app } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);

  const f1 = await a.send("POST", `/api/clients/${client.id}/folders`, { name: "Contracts" });
  assert.equal(f1.statusCode, 200, f1.body);
  const folderId = f1.json().id;

  assert.equal((await a.send("POST", `/api/clients/${client.id}/folders`, { name: "contracts" })).statusCode, 409);

  const ren = await a.send("PATCH", `/api/client-folders/${folderId}`, { name: "Agreements" });
  assert.equal(ren.statusCode, 200);
  assert.equal(ren.json().name, "Agreements");

  const up = await uploadBuffer(a, client.id, "a.txt", Buffer.from("x", "utf8"), folderId);
  assert.equal(up.complete.statusCode, 200, up.complete.body);

  assert.equal((await a.send("DELETE", `/api/client-folders/${folderId}`)).statusCode, 409);
  assert.match((await a.send("DELETE", `/api/client-folders/${folderId}`)).json().error, /not empty/i);

  const f2 = (await a.send("POST", `/api/clients/${client.id}/folders`, { name: "Other" })).json();
  const moved = await a.send("PATCH", `/api/client-files/${up.fileId}`, { folderId: f2.id });
  assert.equal(moved.statusCode, 200);
  assert.equal(moved.json().folderId, f2.id);

  const toRoot = await a.send("PATCH", `/api/client-files/${up.fileId}`, { folderId: null });
  assert.equal(toRoot.statusCode, 200);
  assert.equal(toRoot.json().folderId, null);

  assert.equal((await a.send("DELETE", `/api/client-folders/${folderId}`)).statusCode, 200);
});

test("permissions: Viewer 403 writes / can read; Member other client 404; uploader delete allowed", async () => {
  const { app, db } = await setup(flagsOn);
  await addUser(db, "v@example.com", "Viewer");
  await addUser(db, "m@example.com", "Member");
  const a = await login(app, ADMIN);
  const v = await login(app, "v@example.com");
  const m = await login(app, "m@example.com");

  const client = await makeClient(a, "Admin Client");
  const up = await uploadBuffer(a, client.id, "secret.txt", Buffer.from("s", "utf8"));
  assert.equal(up.complete.statusCode, 200);

  // Viewer can list/download
  assert.equal((await v.get(`/api/clients/${client.id}/files`)).statusCode, 200);
  assert.equal((await v.get(`/api/client-files/${up.fileId}/download`)).statusCode, 200);
  // Viewer writes 403
  assert.equal((await v.send("POST", `/api/clients/${client.id}/folders`, { name: "Nope" })).statusCode, 403);
  assert.equal((await v.send("POST", `/api/clients/${client.id}/files`, { filename: "n.txt", size: 1 })).statusCode, 403);
  assert.equal((await v.send("DELETE", `/api/client-files/${up.fileId}`)).statusCode, 403);

  // Member cannot see admin's client
  assert.equal((await m.get(`/api/clients/${client.id}/files`)).statusCode, 404);
  assert.equal((await m.get(`/api/client-files/${up.fileId}/download`)).statusCode, 404);

  // Member own client: upload then delete as uploader
  const mc = await m.send("POST", "/api/clients", { name: "Member Client" });
  assert.equal(mc.statusCode, 201, mc.body);
  const mid = mc.json().id;
  const mup = await uploadBuffer(m, mid, "mine.txt", Buffer.from("mine", "utf8"));
  assert.equal(mup.complete.statusCode, 200, mup.complete?.body);
  assert.equal((await m.send("DELETE", `/api/client-files/${mup.fileId}`)).statusCode, 200);
});

test("download headers: safe filename with quotes/unicode; rename keeps extension", async () => {
  const { app } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);
  const up = await uploadBuffer(a, client.id, 'quote"café.txt', Buffer.from("ok", "utf8"));
  assert.equal(up.complete.statusCode, 200, up.complete.body);
  const dl = await a.get(`/api/client-files/${up.fileId}/download`);
  assert.equal(dl.statusCode, 200);
  const cd = String(dl.headers["content-disposition"]);
  assert.match(cd, /attachment/);
  assert.match(cd, /filename\*=UTF-8''/);
  // ASCII filename* companion strips " to _; raw quote char must not appear inside the token.
  assert.doesNotMatch(cd, /quote"/);
  assert.match(cd, /filename="quote_/);
  assert.match(cd, /caf%C3%A9|caf_/i);

  const ren = await a.send("PATCH", `/api/client-files/${up.fileId}`, { filename: "renamed.pdf" });
  assert.equal(ren.statusCode, 200);
  assert.match(ren.json().filename, /\.txt$/i);
});

test("client delete removes files and chunks", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);
  const up = await uploadBuffer(a, client.id, "gone.txt", Buffer.from("bye", "utf8"));
  assert.equal(up.complete.statusCode, 200);
  assert.ok(Number((db.prepare("SELECT COUNT(*) n FROM client_file_chunks").get() as any).n) >= 1);

  const del = await a.send("DELETE", `/api/clients/${client.id}`);
  assert.equal(del.statusCode, 200, del.body);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files").get() as any).n), 0);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_file_chunks").get() as any).n), 0);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_folders").get() as any).n), 0);
});

test("backup export/restore roundtrip includes ready files and chunks; uploading excluded", async () => {
  const { app, db } = await setup(flagsOn);
  const a = await login(app, ADMIN);
  const client = await makeClient(a);
  const bytes = Buffer.from("backup-me", "utf8");
  const up = await uploadBuffer(a, client.id, "keep.txt", bytes);
  assert.equal(up.complete.statusCode, 200);

  // leave an uploading row that must not export
  db.prepare(
    `INSERT INTO client_files (id, client_id, folder_id, filename, mime, ext, size, content_hash, status, chunk_count, uploaded_by)
     VALUES ('cfileup', ?, NULL, 'tmp.txt', 'text/plain; charset=utf-8', 'txt', 1, '', 'uploading', 1, 1)`
  ).run(client.id);

  const exported = (await a.get("/api/backup/export")).json();
  assert.ok(exported.tables.client_files.every((r: any) => r.status === "ready"));
  assert.ok(!exported.tables.client_files.some((r: any) => r.id === "cfileup"));
  assert.ok(exported.tables.client_file_chunks.length >= 1);
  assert.ok(typeof exported.tables.client_file_chunks[0].bytes === "string");

  // wipe via restore of export
  const restored = await a.send("POST", "/api/backup/restore", { backup: exported, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM client_files WHERE status = 'ready'").get() as any).n), 1);
  const fileId = (db.prepare("SELECT id FROM client_files WHERE filename = 'keep.txt'").get() as any).id;
  const chunks = db.prepare("SELECT bytes FROM client_file_chunks WHERE file_id = ?").all(fileId) as any[];
  const reassembled = Buffer.concat(chunks.map(c => Buffer.isBuffer(c.bytes) ? c.bytes : Buffer.from(c.bytes)));
  assert.equal(reassembled.toString("utf8"), "backup-me");
});

test("verifyClientFileContent helpers", () => {
  assert.equal(verifyClientFileContent("txt", Buffer.from("hi")), null);
  assert.ok(verifyClientFileContent("txt", Buffer.from([0x00, 0x61])));
  assert.equal(verifyClientFileContent("png", png1x1), null);
  assert.ok(verifyClientFileContent("png", Buffer.from("nope")));
  assert.equal(sha256Hex(Buffer.from("a")), createHash("sha256").update("a").digest("hex"));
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
  assert.equal(Buffer.concat(chunks.map(c => Buffer.from(c.bytes))).toString("utf8"), "still-here");
});
