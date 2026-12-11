// IQ Sig layer: the Phasewick welcome email (copy, sender, subject, attachments). It is the only welcome kit, so it
// is also the fallback. Auto-send stays off on the iqsig Worker (worker/wrangler.jsonc); this keeps the email ready and tested.
import type { BrandWelcomeKit } from "../../brand-layer.js";
import { fillWelcomeTemplate } from "../../welcome-email.js";
import { WELCOME_HTML_TEMPLATE_PHASEWICK } from "./welcome-email-template.js";

/** IQ Sig's live sign-in host, used as the sign-in link when PUBLIC_URL is unset. */
export const IQSIG_PUBLIC_HOST = "iqsig.crmpicks.org";

const hostOf = (url: string) => { try { return new URL(url || "").host; } catch { return ""; } };

export const iqsigWelcomeKit: BrandWelcomeKit = {
  brand: "phasewick",
  isFallback: true,
  matchesPublicUrl: publicUrl => hostOf(publicUrl) === IQSIG_PUBLIC_HOST,
  fallbackSignInUrl: `https://${IQSIG_PUBLIC_HOST}`,
  senderName: "Phasewick",
  subject: "Welcome to Phasewick",
  render(opts) {
    const helpLine = opts.replyToConfigured
      ? "If you have questions, reply to this email or contact your Phasewick administrator."
      : "If you have questions, contact your Phasewick administrator.";
    const html = fillWelcomeTemplate(WELCOME_HTML_TEMPLATE_PHASEWICK, { ...opts, helpLine });
    const text = [
      `Hi ${opts.firstName},`,
      "",
      "Your Phasewick account has been created. Phasewick is your team's workspace for tracking pursuits and follow-ups, so nothing falls through the cracks.",
      "",
      `Sign in: ${opts.signInUrl}`,
      "",
      `Username: ${opts.email}`,
      `Temporary password: ${opts.tempPassword}`,
      "",
      "You will be asked to choose a new password the first time you sign in.",
      "",
      "The Phasewick Guide is attached to this email.",
      "",
      helpLine,
      "",
      "This is an automated message from Phasewick"
    ].join("\n");
    return { html, text };
  },
  // No partner footer: the guide and the mark are enough.
  hasAssets: assets => !!(assets.guide && assets.mark),
  attachments: assets => [
    { content: assets.guide, filename: "Phasewick-Guide.pdf", type: "application/pdf", disposition: "attachment" },
    { content: assets.mark, filename: "phasewick-mark.png", type: "image/png", disposition: "inline", contentId: "phasewick-mark" }
  ]
};
