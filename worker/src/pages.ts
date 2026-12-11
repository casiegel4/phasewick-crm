/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Worker version of app/src/pages.ts: same rendering, page templates come from the embedded assets.
import type { Config } from "./config.js";
import { wordmarkHtml } from "../../app/src/wordmark.js";
import { legacyBodyAttrs, legacyOn } from "../../app/src/legacy-features.js";
import { brandLayerFor } from "../../app/src/brand-layer.js";
import { ASSETS } from "./generated/assets.js";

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

// The embedded ETag is W/"<size>-<sha1 prefix>"; its hash part is the cache-busting version.
const versionOf = (file: string) => /-([0-9a-f]+)"$/.exec(ASSETS["/" + file]?.etag || "")?.[1] ?? null;
const LOCAL_ASSET = /(href|src)="\/([\w.-]+\.(?:css|js))"/g;
const versionAssets = (html: string) => html.replace(LOCAL_ASSET, (m, attr, file) => { const v = versionOf(file); return v ? `${attr}="/${file}?v=${v}"` : m; });
/** Cache-bust local /foo.css and /foo.js links (e.g. the manual page shell). */
export function versionPublicAssets(html: string): string {
  return versionAssets(html);
}

/** Fills the {{APP_NAME}}, {{APP_WORDMARK}}, {{PUBLIC_URL}}, {{DEMO_FOOTER}}, {{SAMPLE_BADGE}}, {{SAMPLE_FOOTNOTE}} and
 *  {{LOGIN_SAMPLE_NOTE}} placeholders in a public HTML page and adds ?v=<hash> to its scripts and styles. */
export function renderPage(page: HtmlPage, config: Pick<Config, "appName" | "demoMode" | "publicUrl"> & Partial<Pick<Config, "sampleNotices" | "loginNotice" | "aiAssistantEnabled" | "roadmapFlowEnabled" | "welcomeEmailEnabled" | "aiMemoryEnabled" | "legacyFeatures">>): string {
  const legacy = config.legacyFeatures || [];
  let rawHtml = ASSETS["/" + page].text!;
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
  // AI memory UI (AI_MEMORY_ENABLED): #/memory page + account/settings hooks. Off stays byte-identical.
  const withMemory = page === "index.html" && config.aiMemoryEnabled
    ? withWelcome.replace("</body>", `  <script src="/ai-memory.js"></script>\n</body>`)
    : withWelcome;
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
