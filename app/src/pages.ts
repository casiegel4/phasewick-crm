import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, type Config } from "./config.js";
import { wordmarkHtml } from "./wordmark.js";
import { VERSION_LENGTH, VERSIONED_LINK } from "./static-cache.js";
import { brandLayerFor, registeredBrandLayers } from "./brand-layer.js";
// Node only: registers the brand layers (the Worker has its own pages.ts and a generated, single-brand registry).
import "./brands/index.js";

const PUBLIC_DIR = path.join(APP_ROOT, "public");
export const HTML_PAGES = ["index.html", "login.html", "logout.html"] as const;
export type HtmlPage = (typeof HTML_PAGES)[number];

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SAMPLE_BADGE = `<span class="sample-badge" title="Every name, agency, partner and number here is made up"><span class="sb-text">Sample<span class="sb-more"> data</span></span></span>`;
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
/** The ?v= content hash of a public file on disk, or null if it can't be read. */
export const fileVersion = (p: string): string | null => {
  try {
    const st = fs.statSync(p), key = `${st.mtimeMs}:${st.size}`;
    const hit = versions.get(p);
    if (hit && hit.key === key) return hit.v;
    const v = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex").slice(0, VERSION_LENGTH);
    versions.set(p, { key, v });
    return v;
  } catch { return null; }
};
const versionAssets = (html: string) => html.replace(VERSIONED_LINK, (m, attr, file) => { const v = fileVersion(publicFile(file)); return v ? `${attr}="/${file}?v=${v}"` : m; });
/** Cache-bust local /foo.css, /foo.js and /brand image links (e.g. the manual page shell). */
export function versionPublicAssets(html: string): string {
  return versionAssets(html);
}

/** Fills the {{APP_NAME}}, {{APP_WORDMARK}}, {{PUBLIC_URL}}, {{SAMPLE_BADGE}} and {{LOGIN_NOTICE}} placeholders in a
 *  public HTML page and adds ?v=<hash> to its scripts, styles and brand images. */
export function renderPage(page: HtmlPage, config: Pick<Config, "appName" | "demoMode" | "publicUrl"> & Partial<Pick<Config, "sampleNotices" | "loginNotice" | "aiAssistantEnabled" | "roadmapFlowEnabled" | "welcomeEmailEnabled">>): string {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, page), "utf8");
  // One pass: a value that itself contains a placeholder (an APP_NAME of "{{PUBLIC_URL}}") is never expanded again.
  // FOR-28 G3: demo wording only when DEMO_MODE=1 (config.demoMode); DEMO_MODE=0 (sampleNotices false) still hides it.
  const notices = config.demoMode === true && config.sampleNotices !== false;
  const values: Record<string, () => string> = {
    "{{APP_WORDMARK}}": () => wordmarkHtml(config.appName),
    "{{APP_NAME}}": () => escapeHtml(config.appName),
    "{{PUBLIC_URL}}": () => escapeHtml(config.publicUrl),
    // The account menu's Sample data badge: shown only in demo mode (DEMO_MODE=1).
    "{{SAMPLE_BADGE}}": () => (notices ? SAMPLE_BADGE : ""),
    // LOGIN_NOTICE (or the default CUI notice in CUI mode): plain text, escaped, line breaks kept.
    "{{LOGIN_NOTICE}}": () => (config.loginNotice ? `<div class="auth-notice" role="note">${config.loginNotice.split("\n").filter(Boolean).map(l => `<p>${escapeHtml(l)}</p>`).join("")}</div>` : ""),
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
  // Brand layer (brand-layer.ts): the IQ Sig layer adds its own stylesheets and scripts from its own folder.
  const layer = brandLayerFor(config);
  const withBrandLayer = layer && layer.renderPage ? layer.renderPage(page, withWelcome, config) : withWelcome;
  const rendered = versionAssets(withBrandLayer).replace(
    /\{\{(?:APP_NAME|APP_WORDMARK|PUBLIC_URL|SAMPLE_BADGE|LOGIN_NOTICE)\}\}/g,
    m => values[m]()
  );
  return rendered;
}
