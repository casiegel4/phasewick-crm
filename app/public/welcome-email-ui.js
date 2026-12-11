/* New-user welcome-email admin notice (served only when WELCOME_EMAIL_ENABLED is on).
   Wraps App.formDialog (swaps the "New user" dialog's intro text) and App.api (after a successful
   POST /api/users that carries a welcomeEmail result, tells the Admin whether it was sent). Both App.* members
   are looked up at call time (not destructured into local consts) by core.js/client.js, so wrapping them here
   after those scripts load still takes effect. CSP: script-src 'self', no inline handlers. */
(function () {
  "use strict";
  if (!window.App) return;
  const App = window.App;

  const NEW_USER_INTRO = "A welcome email with the sign-in link and this starting password will be sent to the new user. They must choose a new password the first time they sign in.";

  const REASON_TEXT = {
    no_mailer: "the email service is not configured on this instance",
    no_assets: "the email attachments are not available on this instance",
    send_failed: "the message could not be sent",
    timeout: "the request to send it timed out"
  };
  const reasonText = reason => REASON_TEXT[reason] || "it could not be sent";

  const originalFormDialog = App.formDialog;
  App.formDialog = function (opts) {
    if (opts && opts.title === "New user") {
      opts = Object.assign({}, opts, { intro: NEW_USER_INTRO });
    }
    return originalFormDialog.call(App, opts);
  };

  const originalApi = App.api;
  App.api = async function (method, url, body, extra) {
    const result = await originalApi.call(App, method, url, body, extra);
    if (method === "POST" && url === "/api/users" && result && typeof result === "object" && "welcomeEmail" in result) {
      const email = String((result && result.email) || "");
      const welcomeEmail = result.welcomeEmail;
      // setTimeout 0 so this runs after the caller's own "Created <email>" toast.
      setTimeout(() => {
        if (welcomeEmail && welcomeEmail.sent) {
          App.toast(`Welcome email sent to ${email}`);
        } else {
          const reason = welcomeEmail ? welcomeEmail.reason : "no_mailer";
          App.openDialog({
            title: "Welcome email not sent",
            body: `<p>The account for <strong>${App.esc(email)}</strong> was created, but the welcome email could not be sent because ${App.esc(reasonText(reason))}.</p>
              <p>Share the starting password with the person directly.</p>`,
            footer: `<button type="button" class="btn" data-close>Close</button>`
          });
        }
      }, 0);
    }
    return result;
  };
})();
