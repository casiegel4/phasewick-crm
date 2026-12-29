// Account security for every signed-in user (#/account): change password, two-step sign-in (authenticator app and
// recovery codes), and the Admin's Settings > Security section and "Reset MFA" action. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const actions = A.actions;
  const when = iso => A.fmtDay(iso); // shared short date (core.js, FOR-28 G13)
  const fieldErr = (form, err) => {
    A.$$(".field-err", form).forEach(n => n.remove());
    const fields = (err && err.data && err.data.fields) || {};
    let first = null;
    for (const [name, msg] of Object.entries(fields)) {
      const input = form.elements[name];
      if (!input) continue;
      const p = document.createElement("p");
      p.className = "field-err small err-text";
      p.textContent = msg;
      input.closest(".field").appendChild(p);
      input.setAttribute("aria-invalid", "true");
      first = first || input;
    }
    const sum = A.$(".form-summary", form);
    if (sum) { sum.textContent = err ? err.message : ""; sum.hidden = !err; }
    if (first) first.focus();
  };
  const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = label; };

  /** Shown once, right after they are made. They live only in this dialog. */
  function showRecoveryCodes(codes, title) {
    A.openDialog({
      title: title || "Your recovery codes", className: "modal-sm",
      body: `<p class="small">Each code signs you in once if you lose your device. Keep them somewhere safe, such as your password manager. They will not be shown again.</p>
        <ol class="recovery-codes block-gap">${codes.map(c => `<li>${esc(c)}</li>`).join("")}</ol>`,
      footer: `<button type="button" class="btn ghost" data-copy>${icon("copy")}Copy</button><button type="button" class="btn" data-close>I saved them</button>`,
      onMount: dlg => {
        A.$("[data-copy]", dlg).addEventListener("click", async e => {
          const btn = e.currentTarget;
          try { await navigator.clipboard.writeText(codes.join("\n")); btn.textContent = "Copied"; } catch (err) { A.toast("Select the codes and copy them."); }
        });
      }
    });
  }

  const codeField = (id, label = "6-digit code from your app") =>
    `<div class="field"><label class="lbl" for="${esc(id)}">${esc(label)}</label><input id="${esc(id)}" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="20" required></div>`;
  const pwField = (id, name, label, auto) =>
    `<div class="field"><label class="lbl" for="${esc(id)}">${esc(label)}</label><input id="${esc(id)}" name="${esc(name)}" type="password" autocomplete="${esc(auto)}" required></div>`;

  // ---------- identity check before a sensitive action ----------
  // The server answers 403 "step_up_required" until this session gave a password or MFA code in the last 10 minutes.
  // A.api calls confirmIdentity and then repeats the request. Resolves true once confirmed, false when closed.
  let asking = null;
  A.confirmIdentity = method => asking || (asking = new Promise(resolve => {
    let ok = false;
    const mfa = method === "mfa", signin = method === "signin", id = A.uid("stepup");
    A.openDialog({
      title: "Confirm it's you", className: "modal-sm", dirtyGuard: false,
      body: signin
        ? `<p class="small">This action needs a recent sign-in. Sign out, sign in again, and repeat it within 10 minutes.</p>`
        : `<form class="form" id="${esc(id)}" novalidate><div class="form-summary" role="alert" hidden></div>
            <p class="small">This is a sensitive action. You won't be asked again for 10 minutes.</p>
            ${mfa ? codeField(`${id}-code`, "Code from your app, or a recovery code") : pwField(`${id}-pw`, "password", "Your current password", "current-password")}</form>`,
      footer: `<button type="button" class="btn ghost" data-close>Cancel</button>${signin ? "" : `<button type="submit" class="btn" form="${esc(id)}">Confirm</button>`}`,
      onMount: (dlg, api) => {
        const f = A.$("form", dlg);
        if (!f) return;
        const input = mfa ? f.elements.code : f.elements.password, btn = A.$('button[type="submit"]', dlg);
        f.addEventListener("submit", async ev => {
          ev.preventDefault();
          if (btn.disabled) return;
          busy(btn, true);
          try {
            await A.api("POST", "/api/account/step-up", mfa ? { code: input.value.trim() } : { password: input.value });
            ok = true;
            api.close();
          } catch (err) { fieldErr(f, err); input.value = ""; busy(btn, false); input.focus(); }
        });
      },
      onClose: () => { asking = null; resolve(ok); }
    });
  }));
  /** For downloads and large uploads: asks only when the last check is missing or about to run out. */
  A.ensureIdentity = async () => {
    const s = await A.api("GET", "/api/account/step-up");
    return s.validForMs > 15000 || A.confirmIdentity(s.method);
  };

  A.views.account = {
    title: "Account security",
    async render(el) {
      el.innerHTML = `<div class="page-head"><div><h1>Account security</h1><p>Your password and two-step sign-in. Changes here are recorded in the activity log.</p></div></div><div id="acct"><p class="muted small">Loading…</p></div>`;
      let s;
      try { s = await A.api("GET", "/api/account/security"); } catch (err) { A.$("#acct", el).innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      const box = A.$("#acct", el);
      if (!box || !box.isConnected) return;
      const mfa = s.mfa, sso = s.sso;
      box.innerHTML = `
        <section class="card sec-card" aria-labelledby="acct-mfa-h"><div class="card-head"><h2 id="acct-mfa-h">Two-step sign-in (MFA)</h2>
          ${mfa.enabled ? A.ui.tag("On", { tone: "ok" }) : A.ui.tag(mfa.required ? "Required" : "Off", { tone: mfa.required ? "warn" : "neutral" })}</div>
          <div class="sec-lead"><span class="sec-ic${mfa.enabled ? " is-on" : ""}" aria-hidden="true">${icon("lock")}</span><div>${mfa.enabled
            ? `<p class="small">An authenticator app is set up${mfa.enabledAt ? ` since ${esc(when(mfa.enabledAt))}` : ""}. You have ${esc(A.plural(mfa.recoveryCodesLeft, "recovery code"))} left.</p>
               <div class="sec-row"><button type="button" class="btn ghost sm" data-acct="regen">Make new recovery codes</button>${mfa.required ? "" : `<button type="button" class="btn danger-ghost sm" data-acct="disable">Turn off</button>`}</div>
               ${mfa.required ? `<p class="small muted">Your organization requires two-step sign-in, so it cannot be turned off. If you lose your device, use a recovery code or ask an Admin to reset it.</p>` : ""}`
            : `<p class="small">Use an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password and others) to make a code each time you sign in with your password.</p>
               <div class="sec-row"><button type="button" class="btn sm" data-acct="setup">${icon("lock")}Set up MFA</button></div>`}</div></div>
          <div id="acct-mfa-flow"></div>
        </section>
        ${s.hasPassword ? `<section class="card sec-card" aria-labelledby="acct-pw-h"><div class="card-head"><h2 id="acct-pw-h">Password</h2></div>
          ${s.passwordChangedAt ? `<p class="small muted">Last changed ${esc(when(s.passwordChangedAt))}.</p>` : ""}
          <form class="form" id="acct-pw" novalidate><div class="form-summary" role="alert" hidden></div>
            ${pwField("acct-cur", "currentPassword", "Current password", "current-password")}
            ${pwField("acct-new", "newPassword", "New password", "new-password")}
            ${pwField("acct-new2", "confirmPassword", "New password again", "new-password")}
            <p class="small muted">Changing it signs you out on every other device.</p>
            <div class="sec-row"><button type="submit" class="btn sm">Change password</button></div></form></section>` : ""}
        ${sso.enabled ? `<section class="card sec-card" aria-labelledby="acct-sso-h"><div class="card-head"><h2 id="acct-sso-h">Single sign-on</h2>${A.ui.tag(sso.linked ? "Linked" : "Not linked", { tone: sso.linked ? "ok" : "neutral" })}</div>
          <p class="small">${sso.linked ? `Your account is linked to ${esc(sso.label)}. Signing in with it uses your organization's password and MFA.` : `Sign in once with ${esc(sso.label)} from the sign-in page to link your account.`}</p></section>` : ""}`;

      // Morning follow-up email: only when the site sends it (FOLLOWUP_EMAILS_ENABLED and a mail sender).
      A.api("GET", "/api/account/notifications").then(n => {
        const fe = n && n.followupEmails;
        if (!fe || !fe.available || !box.isConnected) return;
        const sec = document.createElement("section");
        sec.className = "card sec-card";
        sec.setAttribute("aria-labelledby", "acct-mail-h");
        sec.innerHTML = `<div class="card-head"><h2 id="acct-mail-h">Email reminders</h2></div>
          <label class="toggle"><input type="checkbox" data-acct-fu-email${fe.on ? " checked" : ""}> Email me each morning when I have follow-ups overdue or due that day</label>
          <p class="small muted">Only your own follow-ups are listed, and no email goes out on days with nothing due.</p>`;
        box.appendChild(sec);
        const cb = A.$("[data-acct-fu-email]", sec);
        cb.addEventListener("change", async () => {
          cb.disabled = true;
          try {
            const out = await A.api("PUT", "/api/account/notifications", { followupEmails: cb.checked });
            cb.checked = !!(out.followupEmails && out.followupEmails.on);
            A.toast(cb.checked ? "Morning follow-up email is on." : "Morning follow-up email is off.");
          } catch (err) { cb.checked = !cb.checked; A.toast(err.message); }
          finally { cb.disabled = false; }
        });
      }).catch(() => { /* the rest of the page still works */ });

      const flow = A.$("#acct-mfa-flow", box);
      const reload = () => this.render(el);
      const on = (k, fn) => { const b = A.$(`[data-acct="${k}"]`, box); if (b) b.addEventListener("click", fn); };

      on("setup", async e => {
        const start = e.currentTarget; // null once the request has been awaited
        busy(start, true);
        let p;
        try { p = await A.api("POST", "/api/account/mfa/setup"); } catch (err) { A.toast(err.message); busy(start, false); return; }
        start.hidden = true;
        flow.innerHTML = `<form class="form" id="acct-mfa-confirm" novalidate><div class="form-summary" role="alert" hidden></div>
            <div class="mfa-setup"><img class="mfa-qr" src="${esc(p.qr)}" alt="QR code for your authenticator app" width="200" height="200">
              <ol class="num-steps"><li>Open your authenticator app.</li><li>Scan this QR code with it.</li><li>Enter the code the app shows.</li></ol></div>
            <p class="small mfa-key">Can't scan? Enter this key: <code class="mfa-secret">${esc(p.secret.replace(/(.{4})/g, "$1 ").trim())}</code></p>
            ${codeField("acct-mfa-code")}
            <div class="sec-row"><button type="submit" class="btn sm">Turn on MFA</button><button type="button" class="btn ghost sm" data-cancel>Cancel</button></div></form>`;
        const f = A.$("#acct-mfa-confirm", flow);
        A.$("[data-cancel]", f).addEventListener("click", reload);
        f.code.focus();
        f.addEventListener("submit", async ev => {
          ev.preventDefault();
          const btn = A.$('button[type="submit"]', f);
          busy(btn, true);
          try {
            const out = await A.api("POST", "/api/account/mfa/confirm", { code: f.code.value.trim() });
            A.toast("Two-step sign-in is on.");
            showRecoveryCodes(out.recoveryCodes);
            reload();
          } catch (err) { fieldErr(f, err); f.code.value = ""; busy(btn, false); }
        });
      });

      // Turning MFA off and making new codes both ask for proof, so a session left open cannot do it.
      const proof = (k, title, intro, needPw, run) => on(k, () => {
        flow.innerHTML = `<form class="form" novalidate><div class="form-summary" role="alert" hidden></div><p class="small">${esc(intro)}</p>
            ${needPw ? pwField(`acct-${k}-pw`, "password", "Your password", "current-password") : ""}
            ${codeField(`acct-${k}-code`, needPw ? "Code from your app, or a recovery code" : "6-digit code from your app")}
            <div class="sec-row"><button type="submit" class="btn sm${k === "disable" ? " danger" : ""}">${esc(title)}</button><button type="button" class="btn ghost sm" data-cancel>Cancel</button></div></form>`;
        const f = A.$("form", flow);
        A.$("[data-cancel]", f).addEventListener("click", () => { flow.innerHTML = ""; });
        (f.password || f.code).focus();
        f.addEventListener("submit", async ev => {
          ev.preventDefault();
          const btn = A.$('button[type="submit"]', f);
          busy(btn, true);
          try { await run(f); } catch (err) { fieldErr(f, err); f.code.value = ""; busy(btn, false); }
        });
      });
      proof("disable", "Turn off MFA", "Confirm it's you to turn off two-step sign-in. Your recovery codes stop working.", s.hasPassword, async f => {
        await A.api("POST", "/api/account/mfa/disable", { password: f.password ? f.password.value : "", code: f.code.value.trim() });
        A.toast("Two-step sign-in is off.");
        reload();
      });
      proof("regen", "Make new codes", "Enter the current code from your app. Your old recovery codes stop working.", false, async f => {
        const out = await A.api("POST", "/api/account/mfa/recovery-codes", { code: f.code.value.trim() });
        showRecoveryCodes(out.recoveryCodes, "New recovery codes");
        reload();
      });

      const pw = A.$("#acct-pw", box);
      if (pw) pw.addEventListener("submit", async ev => {
        ev.preventDefault();
        if (pw.newPassword.value !== pw.confirmPassword.value) { fieldErr(pw, Object.assign(new Error("Please fix the highlighted fields."), { data: { fields: { confirmPassword: "The two new passwords do not match." } } })); return; }
        const btn = A.$('button[type="submit"]', pw);
        busy(btn, true);
        try {
          const out = await A.api("POST", "/api/account/password", { currentPassword: pw.currentPassword.value, newPassword: pw.newPassword.value });
          A.toast(out.otherSessionsSignedOut ? `Password changed. Signed out ${A.plural(out.otherSessionsSignedOut, "other session")}.` : "Password changed.");
          reload();
        } catch (err) { fieldErr(pw, err); busy(btn, false); }
      });
    }
  };

  // ---------- Settings > Security (Admin) ----------
  A.securitySettings = async el => {
    const box = A.$("#sec-results", el);
    if (!box) return;
    let s;
    try { s = await A.api("GET", "/api/security"); } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
    if (!box.isConnected) return;
    const sso = s.sso;
    const row = (k, v) => `<dt>${esc(k)}</dt><dd>${v}</dd>`;
    box.innerHTML = `<div class="bk-block"><h3>Two-step sign-in (MFA)</h3>
        <label class="sec-row"><input type="checkbox" data-require-mfa${s.requireMfa ? " checked" : ""}${s.requireMfaLocked ? " disabled" : ""}> <span>Require MFA for everyone who signs in with a password</span></label>
        <p class="small muted">${s.requireMfaLocked ? "MFA is required by the server configuration and cannot be turned off here." : "When on, people without MFA set it up the next time they sign in, and password-only sessions are signed out now. Turn MFA on for your own account first."}</p>
        <p class="small">${esc(`${s.usersWithMfa} of ${A.plural(s.activeUsers, "active user")} use MFA.`)}</p>
        ${s.mfaEncrypted ? "" : `<p class="callout small">${icon("lock")}<span>MFA secrets are not encrypted yet. Ask whoever runs the server to turn on encryption for them before real data goes in.</span></p>`}</div>
      <div class="bk-block"><h3>Single sign-on</h3>
        ${sso.enabled
          ? `<dl class="kv">${row("Provider", esc(sso.label))}${row("Issuer", `<span class="mono">${esc(sso.issuer)}</span>`)}${row("Redirect URI", `<span class="mono">${esc(sso.redirectUri)}</span>`)}
              ${row("New people", sso.jit ? esc(`Added on first sign-in as ${sso.defaultRole}`) : "Must be added here first")}
              ${row("Allowed domains", sso.allowedDomains && sso.allowedDomains.length ? esc(sso.allowedDomains.join(", ")) : "Any")}
              ${row("Roles from provider", sso.roleClaim ? `<span class="mono">${esc(sso.roleClaim)}</span>` : "No, roles are set here")}
              ${row("Provider MFA required", sso.requireMfaClaim ? "Yes" : "No")}
              ${row("Password sign-in", sso.required ? "Admins only (break-glass, with MFA)" : "Allowed")}</dl>
              <p class="small">${esc(`${s.usersWithSso} linked to SSO.`)}</p>`
          : `<p class="small">Not set up.${sso.problem ? ' <span class="err-text">The single sign-on settings on the server are incomplete. Ask whoever runs the server to check them.</span>' : ""}</p>`}
        <p class="small muted">SSO is set up on the server, not here, so a mistake here cannot lock everyone out.</p></div>`;
    const cb = A.$("[data-require-mfa]", box);
    cb.addEventListener("change", async () => {
      cb.disabled = true;
      try {
        const out = await A.api("PUT", "/api/security", { requireMfa: cb.checked });
        A.toast(out.requireMfa ? `MFA is now required.${out.sessionsRevoked ? ` Signed out ${A.plural(out.sessionsRevoked, "password-only session")}.` : ""}` : "MFA is no longer required.");
      } catch (err) { A.toast(err.message); cb.checked = !cb.checked; }
      cb.disabled = false;
    });
  };

  actions["reset-mfa"] = (id, el) => {
    if (!el.closest("#user-results")) return;
    const email = el.dataset.email;
    A.confirm({
      title: "Reset MFA?", confirmLabel: "Reset MFA", danger: true,
      message: `Turn off two-step sign-in for <strong>${esc(email)}</strong> and sign them out everywhere? Do this only after checking it's really them, for example when they lost their phone. If MFA is required, they set it up again at their next sign-in.`,
      onConfirm: async () => {
        try { await A.api("POST", `/api/users/${encodeURIComponent(id)}/reset-mfa`); } catch (err) { A.toast(err.message); return; }
        A.toast(`MFA reset for ${email}.`);
        A.render();
      }
    });
  };
})();
