// worker/scripts/build-assets.mjs's email-assets output (default {} vs --email-assets) and
// worker/src/welcome-mailer.ts's adapter onto a fake send_email binding.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { isSendEmailBinding, mailerFromBinding, type SendEmailBinding } from "../src/welcome-mailer.js";
import type { MailMessage } from "../../app/src/welcome-email.js";

const WORKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(WORKER, "scripts", "build-assets.mjs");
const GENERATED = path.join(WORKER, "src", "generated");

function runBuild(args: string[]) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-email-build-"));
  execFileSync("node", [SCRIPT, "--out", outDir, ...args], { cwd: WORKER, stdio: "pipe" });
  return outDir;
}

// ---------- default run (no --email-assets): {} and byte-identical other outputs ----------
test("build-assets --out <tmp> (no flag): EMAIL_ASSETS is {} and assets/migrations/fixtures are byte-identical to the default src/generated", () => {
  // src/generated holds the test build: the package's pretest/typecheck scripts run `build-assets.mjs --all-brands`
  // (no --email-assets) before tests run, so its EMAIL_ASSETS is {} too.
  const defaultEmailAssets = fs.readFileSync(path.join(GENERATED, "email-assets.ts"), "utf8");
  assert.match(defaultEmailAssets, /export const EMAIL_ASSETS:.*= \{\};/);

  const outDir = runBuild([]);
  try {
    assert.equal(fs.readFileSync(path.join(outDir, "email-assets.ts"), "utf8"), defaultEmailAssets);
    for (const name of ["migrations.ts", "fixtures.ts"]) {
      assert.equal(fs.readFileSync(path.join(outDir, name), "utf8"), fs.readFileSync(path.join(GENERATED, name), "utf8"), name);
    }
    // src/generated is the test build (--all-brands: shared files plus both brand layers), so every asset this
    // single-brand build embeds must be there byte for byte; the test build only adds the other layer's files.
    const entries = (file: string) => fs.readFileSync(file, "utf8").split("\n").filter(l => l.startsWith("  \"/")).map(l => l.replace(/,$/, ""));
    const allBrands = new Set(entries(path.join(GENERATED, "assets.ts")));
    const missing = entries(path.join(outDir, "assets.ts")).filter(l => !allBrands.has(l));
    assert.deepEqual(missing.map(l => l.slice(2, l.indexOf("\":"))), [], "assets.ts entries differ from the test build");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

// The Phasewick guide PDF and logo are not in this repository yet, so --email-assets embeds {} until they are added.
const EMAIL_ASSET_DIR = path.join(WORKER, "src", "brands", "iqsig", "email-assets");
const hasEmailAssets = ["Phasewick-Guide.pdf", "phasewick-mark.png"].every(n => fs.existsSync(path.join(EMAIL_ASSET_DIR, n)));

test("WELCOME_EMAIL_ASSETS=1 env is equivalent to --email-assets", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-email-build-"));
  try {
    execFileSync("node", [SCRIPT, "--out", outDir], { cwd: WORKER, env: { ...process.env, WELCOME_EMAIL_ASSETS: "1" }, stdio: "pipe" });
    const text = fs.readFileSync(path.join(outDir, "email-assets.ts"), "utf8");
    if (hasEmailAssets) assert.match(text, /guide: "/);
    else assert.match(text, /export const EMAIL_ASSETS:.*= \{\};/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

// ---------- --email-assets: real PDF/PNG signatures, other outputs unaffected ----------
test("build-assets --out <tmp> --email-assets: guide decodes to bytes starting with %PDF; the logo has the PNG signature; other outputs unchanged", () => {
  const outDir = runBuild(["--email-assets"]);
  try {
    const mod = path.join(outDir, "email-assets.ts");
    const text = fs.readFileSync(mod, "utf8");
    if (!hasEmailAssets) {
      assert.match(text, /export const EMAIL_ASSETS:.*= \{\};/, "no assets in the repository yet: nothing embedded");
      return;
    }
    const pick = (name: string) => {
      const m = new RegExp(`${name}: "([^"]+)"`).exec(text);
      assert.ok(m, `expected ${name} key in generated email-assets.ts`);
      return Buffer.from(m![1], "base64");
    };
    const guide = pick("guide"), mark = pick("mark");
    assert.equal(guide.subarray(0, 4).toString("latin1"), "%PDF");
    assert.equal(mark.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

    // migrations.ts is unchanged.
    assert.equal(fs.readFileSync(path.join(outDir, "migrations.ts"), "utf8"), fs.readFileSync(path.join(GENERATED, "migrations.ts"), "utf8"), "migrations.ts");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

// ---------- worker mailer adapter ----------
function fakeBinding(impl: (message: unknown) => Promise<unknown>): SendEmailBinding {
  return { send: impl };
}

test("isSendEmailBinding: true only for an object exposing a send function", () => {
  assert.equal(isSendEmailBinding(undefined), false);
  assert.equal(isSendEmailBinding(null), false);
  assert.equal(isSendEmailBinding("EMAIL"), false);
  assert.equal(isSendEmailBinding({}), false);
  assert.equal(isSendEmailBinding({ send: 1 }), false);
  assert.equal(isSendEmailBinding({ send: () => Promise.resolve() }), true);
});

test("mailerFromBinding: maps a MailMessage onto binding.send()'s argument shape, including inline contentId", async () => {
  const calls: unknown[] = [];
  const binding = fakeBinding(async message => { calls.push(message); });
  const mailer = mailerFromBinding(binding);
  const message: MailMessage = {
    from: { email: "welcome@crmpicks.org", name: "Phasewick" },
    to: "nina@example.com",
    subject: "Welcome to Phasewick",
    html: "<p>hi</p>",
    text: "hi",
    replyTo: "help@crmpicks.org",
    attachments: [
      { content: Uint8Array.from([1, 2, 3]), filename: "User-Guide.pdf", type: "application/pdf", disposition: "attachment" },
      { content: Uint8Array.from([4, 5, 6]), filename: "brand-mark.png", type: "image/png", disposition: "inline", contentId: "brand-mark" }
    ]
  };
  await mailer.send(message);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    from: { email: "welcome@crmpicks.org", name: "Phasewick" },
    to: "nina@example.com",
    subject: "Welcome to Phasewick",
    html: "<p>hi</p>",
    text: "hi",
    replyTo: "help@crmpicks.org",
    attachments: [
      { content: Uint8Array.from([1, 2, 3]), filename: "User-Guide.pdf", type: "application/pdf", disposition: "attachment" },
      { content: Uint8Array.from([4, 5, 6]), filename: "brand-mark.png", type: "image/png", disposition: "inline", contentId: "brand-mark" }
    ]
  });
});

test("mailerFromBinding: omits replyTo/contentId when not set", async () => {
  const calls: any[] = [];
  const binding = fakeBinding(async message => { calls.push(message); });
  const mailer = mailerFromBinding(binding);
  await mailer.send({
    from: { email: "welcome@crmpicks.org", name: "Phasewick" },
    to: "nina@example.com",
    subject: "Welcome to Phasewick",
    html: "<p>hi</p>",
    text: "hi",
    attachments: [{ content: Uint8Array.from([1]), filename: "x.pdf", type: "application/pdf", disposition: "attachment" }]
  });
  assert.equal("replyTo" in calls[0], false);
  assert.equal("contentId" in calls[0].attachments[0], false);
});

test("mailerFromBinding: a binding whose send() throws surfaces as a rejection", async () => {
  const binding = fakeBinding(async () => { throw new Error("boom"); });
  const mailer = mailerFromBinding(binding);
  await assert.rejects(
    () => mailer.send({
      from: { email: "welcome@crmpicks.org", name: "Phasewick" }, to: "n@example.com", subject: "s", html: "h", text: "t", attachments: []
    }),
    /boom/
  );
});
