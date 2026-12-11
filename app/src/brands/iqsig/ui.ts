// IQ Sig layer: how the IQ Sig product's own UI is put on a page. The shared page code (pages.ts) renders the common
// HTML, then calls renderIqsigPage through the brand-layer interface. Everything added here is a file in
// brands/iqsig/public/, served only by the iqsig build.
import type { BrandPage, BrandPageConfig } from "../../brand-layer.js";
import type { Config } from "../../config.js";
import { IQSIG_PROPOSAL_TEMPLATE_ID } from "./proposal-template.js";

const css = (file: string) => `<link rel="stylesheet" href="/${file}">`;
const js = (file: string) => `<script src="/${file}"></script>`;

/** IQ Sig stylesheets on the signed-in app, in load order, after the shared styles.css: the IQ Sig design system
 *  and layouts. */
export const IQSIG_APP_STYLES = ["iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"] as const;
/** IQ Sig scripts on the signed-in app. iq-shell.js marks the shell and adds the workspace header; iq-dashboard.js is
 *  IQ Sig's own Dashboard view (it replaces the shared one in the view registry). */
export const IQSIG_APP_SCRIPTS = ["iq-shell.js", "iq-dashboard.js"] as const;
/** IQ Sig stylesheets on the sign-in and signed-out pages. */
export const IQSIG_AUTH_STYLES = ["iq-tokens.css", "iq-components.css"] as const;

const SHARED_SHEET = css("styles.css");
const FIRST_SHARED_LATE_SCRIPT = js("first-run.js");

const insertAfter = (html: string, anchor: string, add: string) =>
  html.includes(anchor) ? html.replace(anchor, () => `${anchor}${add}`) : html;
const insertBefore = (html: string, anchor: string, add: string) =>
  html.includes(anchor) ? html.replace(anchor, () => `${add}${anchor}`) : html;
const lines = (tags: string[]) => tags.map(t => `\n  ${t}`).join("");
/** Adds classes to the <body> tag, keeping any classes it already has. */
const addBodyClass = (html: string, cls: string) =>
  html.replace(/<body(?: class="([^"]*)")?([^>]*)>/, (_m, had: string | undefined, rest: string) => `<body class="${had ? `${cls} ${had}` : cls}"${rest}>`);

/** BrandLayer.renderPage for IQ Sig: adds the IQ Sig sheets after styles.css, marks <body> as the IQ Sig app
 *  (`iq-app`, plus `iq-auth` on the sign-in and signed-out pages), and on the app page adds the IQ Sig scripts after
 *  the shared view scripts. */
export function renderIqsigPage(page: BrandPage, html: string, _config: BrandPageConfig): string {
  let out = html;
  if (page === "index.html") {
    out = insertAfter(out, SHARED_SHEET, lines(IQSIG_APP_STYLES.map(css)));
    out = insertBefore(out, FIRST_SHARED_LATE_SCRIPT, IQSIG_APP_SCRIPTS.map(js).join("\n  ") + "\n  ");
    out = addBodyClass(out, "iq-app");
  } else {
    out = insertAfter(out, SHARED_SHEET, lines(IQSIG_AUTH_STYLES.map(css)));
    out = addBodyClass(out, "iq-app iq-auth");
  }
  return out;
}

/** BrandLayer.bootstrap for IQ Sig: tells the browser which product UI it is and which outline to preselect. */
export function iqsigBootstrap(_config: Config): Record<string, unknown> {
  return { brandUi: "iqsig", preferredProposalTemplateId: IQSIG_PROPOSAL_TEMPLATE_ID };
}
