// IQ Sig layer: how the IQ Sig product's own UI is put on a page. The shared page code (pages.ts) renders the common
// HTML, then calls renderIqsigPage through the brand-layer interface. Everything added here is a file in
// brands/iqsig/public/, served only by the iqsig build.
import type { BrandPage, BrandPageConfig } from "../../brand-layer.js";
import type { Config } from "../../config.js";
import { IQSIG_PROPOSAL_TEMPLATE_ID } from "./proposal-template.js";

const css = (file: string) => `<link rel="stylesheet" href="/${file}">`;
const js = (file: string) => `<script src="/${file}"></script>`;

/** IQ Sig stylesheets on the signed-in app (Chat Home shell), in load order. The first is the indigo brand sheet
 *  (the shared shell's colors swapped for Phasewick's); the rest are the IQ Sig design system and layouts. */
export const IQSIG_APP_STYLES = ["chat-home-phasewick.css", "iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"] as const;
/** IQ Sig scripts on the signed-in app. iq-shell.js marks the shell and adds the workspace header; iq-dashboard.js is
 *  IQ Sig's own Dashboard view (it replaces the shared one in the view registry). */
export const IQSIG_APP_SCRIPTS = ["iq-shell.js", "iq-dashboard.js"] as const;
/** IQ Sig stylesheets on the sign-in and signed-out pages. */
export const IQSIG_AUTH_STYLES = ["chat-home-phasewick.css", "iq-tokens.css", "iq-components.css"] as const;

const SHARED_PAGES_SHEET = css("chat-home-pages.css");
const SHARED_UI_SHEET = css("chat-home-ui.css");
const SHARED_CHAT_MD = js("chat-home-md.js");

const insertAfter = (html: string, anchor: string, add: string) =>
  html.includes(anchor) ? html.replace(anchor, () => `${anchor}${add}`) : html;
const insertBefore = (html: string, anchor: string, add: string) =>
  html.includes(anchor) ? html.replace(anchor, () => `${add}${anchor}`) : html;
const lines = (tags: string[]) => tags.map(t => `\n  ${t}`).join("");

/** BrandLayer.renderPage for IQ Sig. With Chat Home off (no live site runs that way) the page is left as rendered. */
export function renderIqsigPage(page: BrandPage, html: string, config: BrandPageConfig): string {
  let out = html;
  if (!config.chatHomeEnabled) return out;
  if (page === "index.html") {
    out = insertAfter(out, SHARED_PAGES_SHEET, lines(IQSIG_APP_STYLES.map(css)));
    out = insertBefore(out, SHARED_CHAT_MD, IQSIG_APP_SCRIPTS.map(js).join("\n  ") + "\n  ");
  } else {
    out = insertAfter(out, SHARED_UI_SHEET, lines(IQSIG_AUTH_STYLES.map(css)));
  }
  return out;
}

/** BrandLayer.bootstrap for IQ Sig: tells the browser which product UI it is and which outline to preselect. */
export function iqsigBootstrap(_config: Config): Record<string, unknown> {
  return { brandUi: "iqsig", preferredProposalTemplateId: IQSIG_PROPOSAL_TEMPLATE_ID };
}
