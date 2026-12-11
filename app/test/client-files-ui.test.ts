// Client files card UI: kebab actions, move dialog, empty state, no inline handlers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const filesJs = read("client-files.js");
const css = read("styles.css");
const index = read("index.html");

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

test("client-files.js is loaded; CSP-safe", () => {
  assert.ok(index.includes('<script src="/client-files.js"></script>'));
  assert.doesNotMatch(index, /\/(?:sources|doc-viewer)\.js/, "no script tags for the removed sources page or document viewer");
  assert.doesNotMatch(filesJs, /\bon(?:click|change|input|submit|keydown)\s*=/i);
  assert.doesNotMatch(filesJs, /\beval\s*\(|new\s+Function\s*\(/);
  assert.doesNotMatch(filesJs, /https?:\/\/cdn|unpkg\.com|jsdelivr/i);
});

test("client-files.js: kebab menu, move via dialog, empty wording, styled progress", () => {
  assert.match(filesJs, /A\.ui\.menu/);
  assert.match(filesJs, /data-cf-more/);
  assert.match(filesJs, /data-cf-move/);
  assert.match(filesJs, /Move to folder/);
  assert.match(filesJs, /openDialog/);
  assert.match(filesJs, /data-cf-move-select/);
  assert.doesNotMatch(filesJs, /<select data-cf-move=/);
  assert.match(filesJs, /No files in this folder\./);
  assert.match(filesJs, /A\.ui\.empty/);
  assert.match(filesJs, /cf-folder-chip/);
  assert.match(filesJs, /data-cf-folder-more/);
  assert.match(filesJs, /aria-label="Download /);
  // FOR-28 C4: rename / new folder use App.prompt modal, not window.prompt
  assert.match(filesJs, /A\.prompt\(/);
  assert.doesNotMatch(filesJs, /window\.prompt/);
  assert.match(css, /\.cf-folder-chip/);
  assert.match(css, /\.cf-progress-bar/);
  assert.match(css, /\.cf-ext/);
});

test("filesSectionHtml: Preview + Download icon + more; empty uses ui.empty; permissions gate menu", () => {
  const App: any = {
    esc,
    icon: (n: string) => `<svg data-i="${n}"></svg>`,
    fmtDate: (s: string) => `D:${s}`,
    can: (p: string) => p === "edit" || p === "delete",
    ui: {
      empty: (_i: string, t: string, p: string) => `<div class="empty"><strong>${esc(t)}</strong><p>${esc(p)}</p></div>`
    },
    db: { clientFilesEnabled: true },
    api: () => Promise.resolve({})
  };
  vm.runInContext(filesJs, vm.createContext({
    window: { App }, Object, Array, String, Number, Promise, crypto: { subtle: { digest: async () => new ArrayBuffer(32) } },
    btoa: (s: string) => Buffer.from(s, "binary").toString("base64"),
    document: { querySelector: () => null },
    encodeURIComponent, CSS: { escape: (s: string) => s }
  }), { filename: "client-files.js" });

  const emptyHtml = App.clientFiles.filesSectionHtml({ folders: [], files: [], limits: {} }, { id: 1, name: "A" }, {});
  assert.match(emptyHtml, /No files in this folder\./);
  assert.match(emptyHtml, /class="empty"/);
  assert.match(emptyHtml, /data-cf-new-folder/);
  assert.match(emptyHtml, /data-cf-upload/);

  const withFile = App.clientFiles.filesSectionHtml({
    folders: [{ id: "f1", name: "Docs", fileCount: 1 }],
    files: [{
      id: "file1", filename: "Brief <x>.pdf", size: 2048, folderId: null,
      uploadedByName: "Dana", updatedAt: "2026-11-01T12:00:00Z"
    }],
    limits: { usedBytes: 2048, maxTotalBytes: 20 * 1024 * 1024 }
  }, { id: 1, name: "A" }, { folderId: "" });
  assert.match(withFile, /data-cf-preview="file1"/);
  assert.match(withFile, /data-cf-download="file1"/);
  assert.match(withFile, /aria-label="Download Brief &lt;x&gt;\.pdf"/);
  assert.match(withFile, /data-cf-more="file1"/);
  assert.doesNotMatch(withFile, /data-cf-rename=/);
  assert.doesNotMatch(withFile, /<select data-cf-move/);
  assert.match(withFile, /Brief &lt;x&gt;\.pdf/);
  assert.match(withFile, /cf-ext/);

  App.can = () => false;
  const viewer = App.clientFiles.filesSectionHtml({
    folders: [],
    files: [{ id: "file1", filename: "a.pdf", size: 10, folderId: null, uploadedByName: "Dana", updatedAt: "2026-11-01" }],
    limits: {}
  }, { id: 1 }, {});
  assert.match(viewer, /data-cf-preview=/);
  assert.match(viewer, /data-cf-download=/);
  assert.doesNotMatch(viewer, /data-cf-more=/);
  assert.doesNotMatch(viewer, /data-cf-new-folder/);
});

test("every local script and stylesheet on the app page exists", () => {
  const refs = [...index.matchAll(/(?:src|href)="\/([\w.-]+\.(?:js|css))"/g)].map(m => m[1]);
  assert.ok(refs.length > 10);
  const missing = refs.filter(f => !fs.existsSync(path.join(PUBLIC, f)));
  assert.deepEqual(missing, []);
});
