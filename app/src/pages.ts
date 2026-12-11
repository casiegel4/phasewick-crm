import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, type Config } from "./config.js";
import { wordmarkHtml } from "./wordmark.js";
import { legacyBodyAttrs, legacyOn } from "./legacy-features.js";
import { brandLayerFor, registeredBrandLayers } from "./brand-layer.js";
// Node only: registers the brand layers (the Worker has its own pages.ts and a generated, single-brand registry).
import "./brands/index.js";

const PUBLIC_DIR = path.join(APP_ROOT, "public");
export const HTML_PAGES = ["index.html", "login.html", "logout.html"] as const;
export type HtmlPage = (typeof HTML_PAGES)[number];

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const DEMO_FOOTER = `<p class="small muted demo-footer">Demo on fictional data</p>`;
const SAMPLE_BADGE = `<span class="sample-badge" title="Every name, agency, partner and number here is made up"><span class="sb-text">Sample<span class="sb-more"> data</span></span></span>`;
const SAMPLE_FOOTNOTE = `<p class="foot-note"><span class="sample-badge" title="Every name, agency, partner and number here is made up">Sample data</span> Phase 1 runs on fictional data only. Do not enter real records.</p>`;
const LOGIN_SAMPLE_NOTE = `<p class="small muted"><span class="sample-badge">Sample data</span> Phase 1 uses fictional data only.</p>`;
// #49 inline footer privacy (LEGACY_FEATURES=inline-privacy). Main keeps the short About link + template.
const FOOTER_ABOUT_BTN = `<footer class="footer">{{APP_NAME}}{{FOOTER_DATA_NOTE}} <button type="button" class="link-btn footer-about" data-action="about-privacy" aria-haspopup="dialog">About and privacy</button></footer>`;
const FOOTER_INLINE_PRIVACY = `<footer class="footer">{{APP_NAME}}{{FOOTER_DATA_NOTE}} Makes no outside calls unless an Admin enables AI help, which sends pasted notice text or pursuit details to Anthropic or OpenRouter. With a SAM.gov key set, it also pulls public notices from SAM.gov.</footer>`;

/** Attach legacy-* classes + data-legacy on <body> only when LEGACY_FEATURES is non-empty. */
function applyLegacyBody(html: string, features: string[] | undefined): string {
  const list = features || [];
  if (!list.length) return html;
  const { classes, dataLegacy } = legacyBodyAttrs(list);
  if (!classes.length) return html;
  const classStr = escapeHtml(classes.join(" "));
  const dataAttr = ` data-legacy="${escapeHtml(dataLegacy)}"`;
  return html.replace(/<body(\s[^>]*)?>/, (_m, attrs = "") => {
    const a = String(attrs || "");
    if (/\bclass="/i.test(a)) {
      return `<body${a.replace(/\bclass="([^"]*)"/i, (_m2: string, c: string) => `class="${escapeHtml(c)} ${classStr}"`)}${dataAttr}>`;
    }
    return `<body class="${classStr}"${dataAttr}>`;
  });
}

// Short content hash per public file, recomputed only when the file's mtime or size changes.
const versions = new Map<string, { key: string; v: string }>();
// A file not in app/public may be a brand layer's (BrandLayer.publicDir), served at the same root URL.
const publicFile = (file: string) => {
  const shared = path.join(PUBLIC_DIR, file);
  if (fs.existsSync(shared)) return shared;
  for (const l of registeredBrandLayers()) {
    if (l.publicDir && fs.existsSync(path.join(l.publicDir, file))) return path.join(l.publicDir, file);
  }
  return shared;
};
const versionOf = (file: string) => {
  try {
    const p = publicFile(file), st = fs.statSync(p), key = `${st.mtimeMs}:${st.size}`;
    const hit = versions.get(file);
    if (hit && hit.key === key) return hit.v;
    const v = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex").slice(0, 10);
    versions.set(file, { key, v });
    return v;
  } catch { return null; }
};
const LOCAL_ASSET = /(href|src)="\/([\w.-]+\.(?:css|js))"/g;
const versionAssets = (html: string) => html.replace(LOCAL_ASSET, (m, attr, file) => { const v = versionOf(file); return v ? `${attr}="/${file}?v=${v}"` : m; });
/** Cache-bust local /foo.css and /foo.js links (e.g. the manual page shell). */
export function versionPublicAssets(html: string): string {
  return versionAssets(html);
}

/** Fills the {{APP_NAME}}, {{APP_WORDMARK}}, {{PUBLIC_URL}}, {{DEMO_FOOTER}}, {{SAMPLE_BADGE}}, {{SAMPLE_FOOTNOTE}} and
 *  {{LOGIN_SAMPLE_NOTE}} placeholders in a public HTML page and adds ?v=<hash> to its scripts and styles. */
export function renderPage(page: HtmlPage, config: Pick<Config, "appName" | "demoMode" | "publicUrl"> & Partial<Pick<Config, "sampleNotices" | "loginNotice" | "aiAssistantEnabled" | "roadmapFlowEnabled" | "welcomeEmailEnabled" | "chatHomeEnabled" | "aiMemoryEnabled" | "legacyFeatures">>): string {
  const legacy = config.legacyFeatures || [];
  let rawHtml = fs.readFileSync(path.join(PUBLIC_DIR, page), "utf8");
  // inline-privacy (D04): restore the #49 always-visible footer privacy sentence on index only.
  if (page === "index.html" && legacyOn(legacy, "inline-privacy")) {
    rawHtml = rawHtml.replace(FOOTER_ABOUT_BTN, FOOTER_INLINE_PRIVACY);
  }
  const html = rawHtml;
  // One pass: a value that itself contains a placeholder (an APP_NAME of "{{PUBLIC_URL}}") is never expanded again.
  // FOR-28 G3: demo wording only when DEMO_MODE=1 (config.demoMode); DEMO_MODE=0 (sampleNotices false) still hides it.
  const notices = config.demoMode === true && config.sampleNotices !== false;
  const values: Record<string, () => string> = {
    "{{APP_WORDMARK}}": () => wordmarkHtml(config.appName),
    "{{APP_NAME}}": () => escapeHtml(config.appName),
    "{{PUBLIC_URL}}": () => escapeHtml(config.publicUrl),
    "{{DEMO_FOOTER}}": () => (config.demoMode ? DEMO_FOOTER : ""),
    // Sample-data markers and the footer "fictional data" claim: shown only in demo mode (DEMO_MODE=1).
    "{{SAMPLE_BADGE}}": () => (notices ? SAMPLE_BADGE : ""),
    "{{SAMPLE_FOOTNOTE}}": () => (notices ? SAMPLE_FOOTNOTE : ""),
    "{{LOGIN_SAMPLE_NOTE}}": () => (notices ? LOGIN_SAMPLE_NOTE : ""),
    // LOGIN_NOTICE (or the default CUI notice in CUI mode): plain text, escaped, line breaks kept.
    "{{LOGIN_NOTICE}}": () => (config.loginNotice ? `<div class="auth-notice" role="note">${config.loginNotice.split("\n").filter(Boolean).map(l => `<p>${escapeHtml(l)}</p>`).join("")}</div>` : ""),
    "{{FOOTER_DATA_NOTE}}": () => (notices ? " · Phase 1, fictional data." : " ·"),
  };
  // The Ask AI drawer script is only served on installs with AI_ASSISTANT_ENABLED, so other installs get today's index.html byte for byte.
  const withAssistant = page === "index.html" && config.aiAssistantEnabled
    ? html.replace("</body>", `  <script src="/ai-assistant.js"></script>\n</body>`)
    : html;
  // The Flow view script is only served when ROADMAP_FLOW_ENABLED is on (both live sites set it). Off stays byte-for-byte without it.
  const withFlow = page === "index.html" && config.roadmapFlowEnabled
    ? withAssistant.replace('<script src="/roadmap.js"></script>', '<script src="/roadmap.js"></script>\n  <script src="/roadmap-flow.js"></script>')
    : withAssistant;
  // The New-user admin notice script is only served when WELCOME_EMAIL_ENABLED is on. Other
  // installs get today's index.html byte for byte.
  const withWelcome = page === "index.html" && config.welcomeEmailEnabled
    ? withFlow.replace("</body>", `  <script src="/welcome-email-ui.js"></script>\n</body>`)
    : withFlow;
  // Chat Home (CHAT_HOME_ENABLED): styles after styles.css, early theme script after theme.js, body.chat-shell, md helper
  // before chat-home.js (last). Off, or on any other page, byte-for-byte as before.
  // A brand layer may add its own sheets after these (see brandLayerFor below); the shared shell adds none of its own.
  const withChatHome = page === "index.html" && config.chatHomeEnabled
    ? withWelcome
      .replace(
        '<link rel="stylesheet" href="/styles.css">',
        '<link rel="stylesheet" href="/styles.css">\n  <link rel="stylesheet" href="/chat-home.css">\n  <link rel="stylesheet" href="/chat-home-dark.css">\n  <link rel="stylesheet" href="/chat-home-ui.css">\n  <link rel="stylesheet" href="/chat-home-pages.css">'
      )
      .replace('<script src="/theme.js"></script>', '<script src="/theme.js"></script>\n  <script src="/chat-home-theme.js"></script>')
      .replace("<body>", '<body class="chat-shell">')
      .replace("</body>", `  <script src="/chat-home-md.js"></script>\n  <script src="/chat-home.js"></script>\n</body>`)
    : withWelcome;
  // FOR-28 G9: with Chat Home on, the sign-in and signed-out pages wear the product look (teal tokens, warm / dark
  // neutrals, the same card style and the same saved theme) by reusing the chat-shell token and component sheets.
  // Markup, fields, links, MFA steps and login.js are unchanged.
  const withAuthLook = (page === "login.html" || page === "logout.html") && config.chatHomeEnabled
    ? withChatHome
      .replace('<link rel="stylesheet" href="/styles.css">', '<link rel="stylesheet" href="/styles.css">\n  <link rel="stylesheet" href="/chat-home-dark.css">\n  <link rel="stylesheet" href="/chat-home-ui.css">')
      .replace('<script src="/theme.js"></script>', '<script src="/theme.js"></script>\n  <script src="/chat-home-theme.js"></script>')
      .replace("<body>", '<body class="chat-shell auth-shell">')
    : withChatHome;
  // AI memory UI (AI_MEMORY_ENABLED): #/memory page + account/settings hooks. Off stays byte-identical.
  const withMemory = page === "index.html" && config.aiMemoryEnabled
    ? withAuthLook.replace("</body>", `  <script src="/ai-memory.js"></script>\n</body>`)
    : withAuthLook;
  // LEGACY_FEATURES: body classes + data-legacy only when non-empty (unset stays byte-identical).
  const withLegacy = applyLegacyBody(withMemory, legacy);
  // Brand layer (brand-layer.ts): the IQ Sig layer adds its own stylesheets and scripts from its own folder.
  const layer = brandLayerFor(config);
  const withBrandLayer = layer && layer.renderPage ? layer.renderPage(page, withLegacy, config) : withLegacy;
  const rendered = versionAssets(withBrandLayer).replace(
    /\{\{(?:APP_NAME|APP_WORDMARK|PUBLIC_URL|DEMO_FOOTER|SAMPLE_BADGE|SAMPLE_FOOTNOTE|LOGIN_SAMPLE_NOTE|LOGIN_NOTICE|FOOTER_DATA_NOTE)\}\}/g,
    m => values[m]()
  );
  return rendered;
}
