# Status
- Worker tests 57/57, Node app tests 62/62, `npm run typecheck` clean. Black-box 87/87 was last run before the contact record and Settings changes; it does not cover the new routes yet.
- Ported: all routes of the Node app (auth, CSRF, contacts/records, import/export, users incl. password reset, permissions matrix, activity incl. per-record filter, Viewer read-only 403 matrix, whats-new, static pages, healthz, app-info).
- Not ported: nothing known missing. Differences are listed in README.md.
- Cut-over of iqsig.crmpicks.org from the Cloudflare tunnel to this Worker is NOT done; see the report.
