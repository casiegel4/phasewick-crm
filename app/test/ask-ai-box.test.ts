// Prompt 5: the small "Ask AI" box (public/ai-assistant.js). Runs the real script in a node vm against the tiny fake DOM in
// fake-dom.ts with a fake window.App: the box renders only for allowed roles with the flag on, Ask sends one standalone
// question (no history), the answer and its record links go in through textContent, AI-not-set-up and rate limit show
// friendly messages, the field empties once a question is sent, and the top-bar button opens the same box for the pipeline.
// Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { El, FakeDocument, FakeEvent, Target, dispatch, flush, keydown } from "./fake-dom.js";

const read = (f: string) => fs.readFileSync(path.join(APP_ROOT, "public", f), "utf8");
const HOSTILE = '<img src=x onerror="alert(1)">';

type Reply = { ok: true; body: unknown } | { ok: false; status: number; message: string; code?: string };
function rig(o: { role?: string; on?: boolean; reply?: Reply } = {}) {
  const doc = new FakeDocument();
  doc.body.innerHTML = `<header class="top"><div class="top-right"><button type="button" id="theme-btn">Theme</button></div></header><main id="view"></main>`;
  const calls: Array<{ method: string; url: string; body: any }> = [];
  let reply: Reply = o.reply || { ok: true, body: { answer: "Due Friday [1].", sources: [{ n: 1, type: "pursuit", id: "o1", label: "Sample Pilot" }] } };
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const A: any = {
    user: { id: 1, name: "Pat Example", role: o.role || "Editor" },
    db: { aiAssistant: o.on !== false },
    esc,
    icon: (n: string) => `<svg class="i" data-icon="${n}"></svg>`,
    api: async (method: string, url: string, body: any) => {
      calls.push({ method, url, body });
      if (reply.ok) return reply.body;
      const err: any = new Error(reply.message);
      err.status = reply.status;
      err.data = { error: reply.message, ...(reply.code ? { code: reply.code } : {}) };
      throw err;
    }
  };
  const win: any = new Target();
  doc.defaultView = win;
  Object.assign(win, { App: A, document: doc, setTimeout, clearTimeout, console });
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read("ai-assistant.js"), win, { filename: "ai-assistant.js" });
  const $ = (s: string) => doc.querySelector(s) as El;
  const mount = (type: string, id?: string) => {
    $("#view").innerHTML = A.aiAssistant.boxHtml(type, id);
    return $("#view [data-ai-box]");
  };
  const askIn = async (box: El, q: string) => {
    const input = box.querySelector("[data-ai-input]") as El;
    input.value = q;
    dispatch(box.querySelector("[data-ai-form]") as El, new FakeEvent("submit"));
    await flush();
  };
  return { doc, A, $, calls, mount, askIn, setReply: (r: Reply) => { reply = r; } };
}

test("box renders compact markup with the small Ask AI heading, one field and one Ask button", () => {
  const r = rig();
  const box = r.mount("client", "7");
  assert.ok(box);
  assert.equal(box.dataset.aiType, "client");
  assert.equal(box.dataset.aiId, "7");
  assert.equal(box.querySelector(".ask-ai-h")!.textContent, "Ask AI");
  assert.equal(box.querySelectorAll("input").length, 1);
  assert.equal((box.querySelector("[data-ai-input]") as El).placeholder, "Ask about this client...");
  assert.equal(box.querySelectorAll("button").length, 1);
  assert.equal(box.querySelector("[data-ai-ask]")!.textContent, "Ask");
  // No chat furniture: no history list, bubbles, model picker or new-chat control.
  const html = box.outerHTML;
  assert.doesNotMatch(html, /bubble|history|New chat|model|textarea|select/i);
  assert.equal((r.mount("pursuit", "o1").querySelector("[data-ai-input]") as El).placeholder, "Ask about this pursuit...");
});

test("box is not rendered when the flag is off or for Members and Viewers", () => {
  assert.equal(rig({ on: false }).A.aiAssistant.boxHtml("client", "1"), "");
  assert.equal(rig({ role: "Member" }).A.aiAssistant.boxHtml("pursuit", "o1"), "");
  assert.equal(rig({ role: "Viewer" }).A.aiAssistant.boxHtml("pursuit", "o1"), "");
  assert.notEqual(rig({ role: "Manager" }).A.aiAssistant.boxHtml("pursuit", "o1"), "");
  assert.equal(rig().A.aiAssistant.boxHtml("not-a-type", "1"), "");
});

test("Ask sends one standalone question with the record context and shows the answer with record links", async () => {
  const r = rig({ reply: { ok: true, body: { answer: `Due Friday [1]. ${HOSTILE}`, sources: [
    { n: 1, type: "pursuit", id: "o 1", label: `Sample ${HOSTILE} Pilot` },
    { n: 2, type: "file", id: "f1", label: "brief.txt", clientId: 7 },
    { n: 3, type: "client", id: "7", label: "Sample Client" }
  ] } } });
  const box = r.mount("client", "7");
  await r.askIn(box, "  When is it due?  ");
  assert.deepEqual(JSON.parse(JSON.stringify(r.calls)), [{ method: "POST", url: "/api/ai/ask", body: { question: "When is it due?", context: { type: "client", id: 7 } } }]);
  assert.ok(!("history" in r.calls[0].body), "no history is ever sent");
  const ans = box.querySelector("[data-ai-answer]") as El;
  assert.equal(ans.hidden, false);
  assert.equal(ans.textContent, `Due Friday [1]. ${HOSTILE}`);
  assert.equal(ans.querySelectorAll("img").length, 0, "answer text is never parsed as HTML");
  const links = box.querySelectorAll(".ask-ai-src");
  assert.deepEqual(links.map(a => a.getAttribute("href")), ["#/pursuit/o%201", "#/clients/7/files", "#/clients/7"]);
  assert.equal(links[0].textContent, `Sample ${HOSTILE} Pilot`);
  assert.equal(box.querySelectorAll("img").length, 0);
  assert.deepEqual(box.querySelectorAll(".ask-ai-src-n").map(n => n.textContent), ["[1]", "[2]", "[3]"]);
  assert.equal((box.querySelector("[data-ai-ask]") as El).disabled, false);

  // A second question replaces the first answer; nothing piles up.
  r.setReply({ ok: true, body: { answer: "Second answer.", sources: [] } });
  await r.askIn(box, "Anything else?");
  assert.equal(r.calls[1].body.question, "Anything else?");
  assert.equal(box.querySelector("[data-ai-answer]")!.textContent, "Second answer.");
  assert.equal((box.querySelector("[data-ai-sources]") as El).hidden, true);
  assert.equal(box.querySelectorAll(".ask-ai-answer").length, 1);
});

test("the field empties once a question is sent, and the question stays above its answer", async () => {
  const r = rig();
  const box = r.mount("pursuit", "o1");
  await r.askIn(box, "Summarize");
  const input = box.querySelector("[data-ai-input]") as El;
  assert.equal(input.value, "");
  assert.equal(box.querySelector("[data-ai-q]")!.textContent, "Summarize");
  dispatch(input, new FakeEvent("input"));
  assert.equal((box.querySelector("[data-ai-answer]") as El).hidden, false, "an empty field leaves the answer up");
});

test("a question that fails goes back in the field", async () => {
  const r = rig({ reply: { ok: false, status: 429, message: "Slow down" } as Reply });
  const box = r.mount("pursuit", "o1");
  await r.askIn(box, "Summarize");
  assert.equal((box.querySelector("[data-ai-input]") as El).value, "Summarize");
});

test("an empty question asks nothing and says so", async () => {
  const r = rig();
  const box = r.mount("pursuit", "o1");
  await r.askIn(box, "   ");
  assert.equal(r.calls.length, 0);
  assert.equal(box.querySelector("[data-ai-msg]")!.textContent, "Type a question first.");
});

test("AI not set up shows a friendly message, not an error", async () => {
  const msg = "AI isn't set up on this site yet. Ask an Admin to add an AI key.";
  const r = rig({ reply: { ok: false, status: 503, message: msg, code: "ai_not_set_up" } });
  const box = r.mount("pursuit", "o1");
  await r.askIn(box, "Hello?");
  const m = box.querySelector("[data-ai-msg]") as El;
  assert.equal(m.textContent, msg);
  assert.ok(m.classList.contains("is-info"));
  assert.ok(!m.classList.contains("is-bad"));
  assert.equal((box.querySelector("[data-ai-answer]") as El).hidden, true);
});

test("rate limit shows a calm wait message; other errors show the server's words", async () => {
  const r = rig({ reply: { ok: false, status: 429, message: "You are using AI help too quickly. Wait a minute and try again." } });
  const box = r.mount("pursuit", "o1");
  await r.askIn(box, "Again?");
  const m = box.querySelector("[data-ai-msg]") as El;
  assert.match(m.textContent, /too quickly/);
  assert.ok(m.classList.contains("is-info"));
  r.setReply({ ok: false, status: 404, message: "Not found." });
  await r.askIn(box, "Again?");
  assert.equal(m.textContent, "Not found.");
  assert.ok(m.classList.contains("is-bad"));
});

test("top-bar button opens the same box for the whole pipeline; Esc closes it and returns focus", async () => {
  const r = rig();
  r.A.aiAssistant.syncTopButton();
  const btn = r.$("#ask-ai-btn");
  assert.ok(btn, "button added to the top bar");
  assert.ok(r.$(".top-right").children.includes(btn), "the button sits in the top bar");
  btn.click();
  const pop = r.$("#ask-ai-pop");
  assert.ok(pop);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  const box = pop.querySelector("[data-ai-box]") as El;
  assert.equal(box.dataset.aiType, "pipeline");
  assert.equal((box.querySelector("[data-ai-input]") as El).placeholder, "Ask about your pipeline...");
  assert.equal(r.doc.activeElement, box.querySelector("[data-ai-input]"));
  await r.askIn(box, "What is due soon?");
  assert.deepEqual(JSON.parse(JSON.stringify(r.calls[0].body)), { question: "What is due soon?", context: { type: "pipeline" } });
  keydown(r.doc.activeElement, "Escape");
  assert.equal(r.$("#ask-ai-pop"), null);
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(r.doc.activeElement, btn);

  // Not allowed: the button is removed.
  r.A.user.role = "Viewer";
  r.A.aiAssistant.syncTopButton();
  assert.equal(r.$("#ask-ai-btn"), null);
});

test("record pages place the box in the right column and the client page at the bottom; old drawer launchers are gone", () => {
  const client = read("client.js"), clients = read("clients.js");
  assert.match(client, /<aside class="rec-right" aria-label="Summary">\$\{o\.leftHtml \|\| ""\}\$\{o\.rightHtml \|\| ""\}\$\{askBox\(o\.kind, o\.id\)\}<\/aside>/, "the Ask AI box ends the right rail");
  assert.match(clients, /client-ask-ai[^\n]*boxHtml\("client", client\.id\)/);
  for (const js of [client, clients]) assert.doesNotMatch(js, /recordButtonHtml|aiAssistant\.open\(|ask-ai-record/);
  assert.doesNotMatch(read("ai-assistant.js"), /history:|convos|ai-bubble|ai-drawer|MAX_HISTORY/);
});
