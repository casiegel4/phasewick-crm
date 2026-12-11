// User manual routes and HTML shell. Shared by app/src/app.ts and worker/src/app.ts.
// Guide bytes live in worker/src/brands/<layer>/manual/ (source) and worker src/generated/manual.ts (embedded at build time).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import { brandAssetsFor } from "./brand.js";

export type ManualBrand = "phasewick";

export interface EmbeddedManual {
  brand: ManualBrand;
  bodyHtml: string;
  images: Record<string, { type: string; b64: string }>;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SAFE_ASSET = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(png|svg)$/;

export function extractManualBody(html: string): string {
  const m = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
  if (!m) throw new Error("manual HTML missing <body>");
  return m[1].trim();
}

export function rewriteManualImgSrc(bodyHtml: string): string {
  return bodyHtml.replace(/src="assets\/([^"]+)"/g, (_all, file: string) => `src="/manual/assets/${file}"`);
}

export interface TocEntry { href: string; num: string; title: string }

export function parseManualToc(bodyHtml: string): TocEntry[] {
  const out: TocEntry[] = [];
  const re = /<li><a href="#([^"]+)"><span class="tn">([^<]*)<\/span><span class="tt">([^<]*)<\/span>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyHtml))) out.push({ href: m[1], num: m[2], title: m[3] });
  return out;
}

/** Use figcaption prose as alt text when the guide left alt empty. */
export function enrichManualFigureAlt(bodyHtml: string): string {
  return bodyHtml.replace(
    /<img src="([^"]+)" alt="">(\s*<figcaption><span>[^<]*<\/span>)([^<]+)(<\/figcaption>)/g,
    (_m, src: string, mid: string, text: string, end: string) => `<img src="${src}" alt="${esc(text.trim())}">${mid}${text}${end}`
  );
}

/** Drop inline layout from embedded guide HTML (print/PDF source); prose is unchanged. */
export function sanitizeManualEmbeddedLayout(bodyHtml: string): string {
  return bodyHtml
    .replace(/\sstyle="[^"]*"/gi, "")
    .replace(/\swidth="[^"]*"/gi, "")
    .replace(/\scols="[^"]*"/gi, "");
}

/** Inline stylesheet for /manual (also asserted in tests for rule order). */
export const MANUAL_STYLES = `
.manual-page { margin: 0; background: var(--bg); color: var(--text); line-height: 1.55; font-size: 15px; overflow-x: clip; }
.manual-top { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding: 14px 20px; border-bottom: 1px solid var(--line); background: var(--surface); position: sticky; top: 0; z-index: 20; }
.manual-top img { width: 40px; height: 40px; flex-shrink: 0; }
.manual-top h1 { margin: 0; font-size: 1.15rem; font-weight: 650; flex: 1; min-width: 8rem; }
.manual-back { color: var(--link); text-decoration: none; font-weight: 600; }
.manual-back:hover { text-decoration: underline; }
.manual-layout { display: grid; grid-template-columns: minmax(0, 1fr); max-width: 1100px; margin: 0 auto; padding: 0 16px 48px; gap: 24px; }
.manual-body .toc { display: none !important; }
.manual-nav-desktop { display: none; }
.manual-nav-desktop h2 { font-size: .8rem; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 0 0 10px; font-weight: 650; }
.manual-nav-desktop ol { list-style: none; padding: 0; margin: 0; }
.manual-nav-desktop a { display: block; padding: 6px 0; color: var(--text); text-decoration: none; font-size: .92rem; border-bottom: 1px solid var(--line); line-height: 1.35; }
.manual-nav-desktop a:hover { color: var(--link); }
.manual-nav-desktop .tn { color: var(--primary); font-weight: 700; margin-right: 8px; font-variant-numeric: tabular-nums; }
.manual-toc-mobile { margin: 16px 0; border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 10px 14px; background: var(--surface-2); }
.manual-toc-mobile summary { cursor: pointer; font-weight: 650; color: var(--primary); }
.manual-toc-mobile ol { margin: 12px 0 0; padding: 0; list-style: none; }
.manual-toc-mobile a { display: flex; gap: 10px; padding: 6px 0; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--line); }
.manual-toc-mobile .tn { color: var(--primary); font-weight: 700; font-variant-numeric: tabular-nums; min-width: 2rem; }
.manual-body { min-width: 0; grid-column: 1 / -1; }
.manual-body > main { max-width: 100%; }
.manual-body .chapter { margin-top: 2.5rem; page-break-before: auto; }
.manual-body .chapter.flow { margin-top: 1.5rem; }
.manual-body .pb { display: none; }
.manual-body h1 { font-size: 1.65rem; line-height: 1.2; margin: 0 0 1rem; font-weight: 700; padding-bottom: .65rem; border-bottom: 3px solid var(--primary); display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.manual-body h1 .num { font-size: .85rem; color: var(--on-primary, #fff); background: var(--primary); border-radius: 6px; padding: 2px 7px; font-weight: 700; font-variant-numeric: tabular-nums; }
.manual-body h2 { font-size: 1.15rem; margin: 1.4rem 0 .4rem; color: var(--primary); font-weight: 650; }
.manual-body h3 { font-size: 1rem; margin: 1rem 0 .35rem; font-weight: 650; }
.manual-body p, .manual-body ul, .manual-body ol { margin: 0 0 .75rem; }
.manual-body strong { font-weight: 600; color: inherit; }
.manual-body ul, .manual-body ol { padding-left: 1.35em; }
.manual-body ol li::marker, .manual-body ul li::marker { color: var(--primary); font-weight: 600; }
.manual-body code { font-family: ui-monospace, monospace; font-size: .88em; background: var(--surface-3); padding: .05em .35em; border-radius: 4px; color: var(--text); }
.manual-body blockquote { margin: 12px 0; padding: 10px 14px; border-radius: 8px; }
.manual-body blockquote.tip { background: var(--primary-soft); border-left: 4px solid var(--primary); }
.manual-body blockquote.note { background: var(--warn-soft); border-left: 4px solid var(--warn); color: var(--text); }
.manual-body blockquote p strong:first-child { display: block; font-size: .72rem; text-transform: uppercase; letter-spacing: .1em; margin-bottom: 2px; color: var(--primary); }
.manual-body blockquote.note p strong:first-child { color: var(--warn); }
.manual-body figure.fig { margin: 14px 0 20px; clear: both; max-width: 100%; }
.manual-body figure.fig.tall { float: none; width: auto; max-width: 100%; margin: 14px 0 20px; }
.manual-body figure.fig img { max-width: 100%; width: auto; height: auto; display: block; margin: 0 auto; border: 1px solid var(--line); border-radius: 8px; box-shadow: var(--shadow-sm, 0 2px 10px rgba(0,0,0,.08)); }
.manual-body figcaption { font-size: .82rem; color: var(--muted); margin-top: 6px; text-align: center; line-height: 1.4; }
.manual-body figcaption span { color: var(--primary); font-weight: 650; margin-right: 6px; }
.manual-body table { width: 100%; max-width: 100%; border-collapse: collapse; font-size: .9rem; margin: 8px 0 14px; display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; }
.manual-body th { text-align: left; background: var(--primary); color: var(--on-primary, #fff); padding: 7px 10px; white-space: nowrap; font-weight: 600; }
.manual-body td { padding: 6px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
.manual-body tr:nth-child(even) td { background: var(--surface-2); }
.manual-body .howto { margin-top: 1rem; background: var(--primary-soft); border-radius: 10px; padding: 14px 18px; }
.manual-body a { color: var(--link); }
.manual-body a:hover { text-decoration: underline; }
.manual-body .toc .tp, .manual-body .howto h3 { color: var(--primary); }
@media (min-width: 960px) {
  .manual-layout { grid-template-columns: 220px minmax(0, 1fr); padding: 24px 28px 64px; align-items: start; }
  .manual-layout:not(:has(.manual-nav-desktop)) { grid-template-columns: minmax(0, 1fr); }
  .manual-nav-desktop { display: block; grid-column: 1; position: sticky; top: 76px; max-height: calc(100vh - 96px); overflow: auto; padding-right: 8px; }
  .manual-body { grid-column: 2; }
  .manual-layout:not(:has(.manual-nav-desktop)) .manual-body { grid-column: 1; }
  .manual-body > main { max-width: min(820px, 100%); }
  .manual-toc-mobile { display: none !important; }
}
`;

function navListHtml(entries: TocEntry[], className: string) {
  if (!entries.length) return "";
  return `<${className === "manual-nav-desktop" ? "nav" : "div"} class="${className}" aria-label="Contents">` +
    (className === "manual-nav-desktop" ? "<h2>Contents</h2>" : "") +
    "<ol>" + entries.map(e => `<li><a href="#${esc(e.href)}"><span class="tn">${esc(e.num)}</span>${esc(e.title)}</a></li>`).join("") +
    "</ol></" + (className === "manual-nav-desktop" ? "nav" : "div") + ">";
}

export type ManualPageConfig = Pick<Config, "appName" | "chatHomeEnabled">;

export function renderManualPage(manual: EmbeddedManual, config: ManualPageConfig): string {
  const assets = brandAssetsFor();
  const bodyHtml = enrichManualFigureAlt(sanitizeManualEmbeddedLayout(manual.bodyHtml));
  const toc = parseManualToc(bodyHtml);
  const mobileToc = `<details class="manual-toc-mobile"><summary>Contents</summary>${navListHtml(toc, "manual-toc-inner")}</details>`;
  const desktopNav = navListHtml(toc, "manual-nav-desktop");
  const brandSheet = '\n  <link rel="stylesheet" href="/chat-home-phasewick.css">';
  const styleLinks = config.chatHomeEnabled
    ? '<link rel="stylesheet" href="/styles.css">\n  <link rel="stylesheet" href="/chat-home.css">\n  <link rel="stylesheet" href="/chat-home-dark.css">\n  <link rel="stylesheet" href="/chat-home-ui.css">\n  <link rel="stylesheet" href="/chat-home-pages.css">' + brandSheet
    : '<link rel="stylesheet" href="/styles.css">';
  const themeScripts = config.chatHomeEnabled
    ? '<script src="/theme.js"></script>\n  <script src="/chat-home-theme.js"></script>'
    : '<script src="/theme.js"></script>';
  const bodyClass = config.chatHomeEnabled ? "chat-shell manual-page" : "manual-page";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <meta name="color-scheme" content="light dark">
  <title>User manual · ${esc(config.appName)}</title>
  <link rel="icon" href="${esc(assets.favicon32)}" type="image/png" sizes="32x32">
  ${styleLinks}
  ${themeScripts}
  <style>${MANUAL_STYLES}</style>
</head>
<body class="${bodyClass}">
  <header class="manual-top">
    <img src="${esc(assets.mark)}" alt="">
    <h1>User manual</h1>
    <a class="manual-back" href="/">Back to app</a>
  </header>
  <div class="manual-layout">
    ${desktopNav}
    <div class="manual-body">
      ${mobileToc}
      ${bodyHtml}
    </div>
  </div>
</body>
</html>`;
}

type ManualDeps = {
  loadManual?: () => EmbeddedManual | undefined;
  versionAssets?: (html: string) => string;
};

function resolveManual(deps: ManualDeps): EmbeddedManual | undefined {
  const manual = deps.loadManual?.();
  if (!manual) return undefined;
  if (manual.brand !== "phasewick") return undefined;
  return manual;
}

export function registerManualRoutes(app: FastifyInstance, config: ManualPageConfig, deps: ManualDeps = {}) {
  app.get("/manual", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.redirect("/login");
    const manual = resolveManual(deps);
    if (!manual) return reply.code(404).type("text/plain").send("Not found");
    let html = renderManualPage(manual, config);
    if (deps.versionAssets) html = deps.versionAssets(html);
    return reply.header("Cache-Control", "no-store").type("text/html; charset=utf-8").send(html);
  });

  app.get("/manual/assets/:file", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: "Please sign in." });
    const manual = resolveManual(deps);
    if (!manual) return reply.code(404).send();
    const file = String((req.params as { file?: string }).file || "");
    if (!SAFE_ASSET.test(file) || file.includes("..") || file.includes("/")) return reply.code(404).send();
    const img = manual.images[file];
    if (!img) return reply.code(404).send();
    return reply.header("Cache-Control", "private, no-store").type(img.type).send(decodeManualImageBytes(img.b64));
  });
}

/** Worker runtime: decode base64 without Node Buffer (when manual routes run in the DO). */
export function decodeManualImageBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}