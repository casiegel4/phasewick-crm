(function () {
  "use strict";
  const form = document.getElementById("login-form");
  const errBox = document.getElementById("login-error");
  const btn = document.getElementById("login-btn");
  const sessionBox = document.getElementById("login-session");
  const sessionMsg = document.getElementById("login-session-msg");
  const continueBtn = document.getElementById("login-continue");
  const signOutBtn = document.getElementById("login-signout");
  const $ = id => document.getElementById(id);
  const ssoBox = $("login-sso"), ssoBtn = $("login-sso-btn"), showPwBtn = $("login-show-password");
  const mfaForm = $("mfa-form"), mfaErr = $("mfa-error"), mfaBtn = $("mfa-btn");
  const enrollForm = $("enroll-form"), enrollErr = $("enroll-error"), enrollBtn = $("enroll-btn");
  const recoveryBox = $("recovery-box"), recoveryList = $("recovery-list");
  const forgotBtn = $("login-forgot"), forgotForm = $("forgot-form"), resetForm = $("reset-form");
  const title = $("login-title");
  // Hides or shows an element that may not be on the page.
  const vis = (el, shown) => { if (el) el.hidden = !shown; };
  let csrf = "";
  let startEnroll = null;
  let sessionCsrf = "";
  // Sent here by idle sign-out (core.js): say why, so the sign-in page is not a surprise.
  try { if (new URLSearchParams(location.search).get("reason") === "idle") vis($("login-idle"), true); } catch (e) { /* old browser */ }

  // The eye in the password field shows what was typed; it goes back to dots when the form is sent.
  const eye = $("login-eye");
  const showPassword = on => {
    if (!eye) return;
    form.password.type = on ? "text" : "password";
    eye.setAttribute("aria-pressed", String(on));
  };
  if (eye) {
    eye.addEventListener("click", () => { showPassword(form.password.type === "password"); form.password.focus(); });
    form.addEventListener("submit", () => showPassword(false));
  }

  const showError = msg => { errBox.textContent = msg; errBox.hidden = false; };
  const errorIn = (box, msg) => { box.textContent = msg; box.hidden = false; };
  // Only one step of the sign-in shows at a time.
  const showStep = (step, heading) => {
    form.hidden = step !== "password";
    vis(ssoBox, step === "password" && ssoBox.dataset.enabled);
    if (step === "password" && ssoBox && ssoBox.dataset.required === "1" && !ssoBox.dataset.passwordShown) form.hidden = true;
    vis(mfaForm, step === "mfa");
    vis(enrollForm, step === "enroll");
    vis(recoveryBox, step === "recovery");
    vis(forgotForm, step === "forgot");
    vis(resetForm, step === "reset");
    sessionBox.hidden = step !== "session";
    if (title) title.textContent = heading || "Sign in";
  };
  const backToPassword = msg => {
    showStep("password");
    form.password.value = "";
    if (msg) showError(msg);
    (form.hidden && ssoBtn ? ssoBtn : form.password).focus();
  };
  const postJson = (url, body) => fetch(url, {
    method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    body: JSON.stringify(body || {})
  }).then(async res => ({ res, data: await res.json().catch(() => ({})) }));

  const SSO_ERRORS = {
    state: "That sign-in link expired or was already used. Try again.",
    expired: "That sign-in link expired or was already used. Try again.",
    provider_denied: "Sign-in was cancelled at your identity provider.",
    provider_error: "Your identity provider returned an error. Try again, or ask your Admin.",
    provider_unreachable: "Could not reach your identity provider. Try again in a moment.",
    issuer_mismatch: "Your identity provider's reply did not match its settings. Ask your Admin to check the SSO setup.",
    bad_token: "Your identity provider's reply could not be verified. Ask your Admin to check the SSO setup.",
    no_email: "Your identity provider did not share an email address. Ask your Admin to check the SSO setup.",
    email_unverified: "Your identity provider says your email address is not verified.",
    domain: "Your email domain is not allowed to sign in here.",
    no_account: "There is no account for you here yet. Ask an Admin to add you.",
    inactive: "Your account is turned off. Ask an Admin to turn it back on.",
    conflict: "Your email is already linked to a different SSO identity. Ask an Admin to help.",
    mfa_claim: "This app needs you to sign in to your identity provider with MFA. Sign in again with your second factor."
  };
  // The SSO and MFA parts of the page are optional: without them this script is the plain password sign-in.
  if (ssoBox) {
    const ssoError = new URLSearchParams(location.search).get("sso_error");
    if (ssoError) showError(SSO_ERRORS[ssoError] || "Single sign-on did not finish. Try again.");
    fetch("/api/auth/options", { credentials: "same-origin" }).then(r => r.ok ? r.json() : null).then(o => {
      if (!o || !o.sso || !o.sso.enabled) return;
      ssoBtn.textContent = `Sign in with ${o.sso.label || "SSO"}`;
      ssoBtn.href = o.sso.url || "/api/auth/sso/start";
      ssoBox.dataset.enabled = "1";
      if (o.ssoRequired) {
        // Password sign-in is only for Admins (break-glass), so it stays tucked away.
        ssoBox.dataset.required = "1";
        $("login-sso-divider").hidden = true;
        showPwBtn.hidden = false;
        if (ssoError) { errBox.hidden = true; errorIn($("sso-error"), SSO_ERRORS[ssoError] || "Single sign-on did not finish. Try again."); }
      }
      if (!form.hidden && sessionBox.hidden) { showStep("password"); if (form.hidden) ssoBtn.focus(); }
    }).catch(() => {});
    showPwBtn.addEventListener("click", () => {
      ssoBox.dataset.passwordShown = "1";
      showPwBtn.hidden = true;
      form.hidden = false;
      form.email.focus();
    });
  }

  const finish = data => {
    if (data && data.recoveryCodesLeft !== undefined && data.recoveryCodesLeft <= 3) {
      sessionMsg.textContent = data.recoveryCodesLeft === 0
        ? "You used your last recovery code. Make new ones now under Account security."
        : `You have ${data.recoveryCodesLeft} recovery code${data.recoveryCodesLeft === 1 ? "" : "s"} left. Make new ones under Account security.`;
      signOutBtn.hidden = true;
      continueTo = "/#/account";
      showStep("session", "Signed in");
      continueBtn.focus();
      return;
    }
    location.href = "/";
  };

  if (mfaForm && enrollForm && recoveryBox) {
    // ---------- second step: a code from the authenticator app, or a recovery code ----------
    mfaForm.addEventListener("submit", async e => {
      e.preventDefault();
      mfaErr.hidden = true;
      const code = mfaForm.code.value.trim();
      if (!code) { errorIn(mfaErr, "Enter the code from your app."); mfaForm.code.focus(); return; }
      mfaBtn.disabled = true; mfaBtn.textContent = "Checking…";
      try {
        const { res, data } = await postJson("/api/auth/mfa/verify", { code });
        if (res.ok) { finish(data); return; }
        if (data.code === "challenge_expired" || res.status === 423) { backToPassword(data.error); return; }
        errorIn(mfaErr, data.error || "That code did not work. Try again.");
        mfaForm.code.value = ""; mfaForm.code.focus();
      } catch { errorIn(mfaErr, "Could not reach the server. Try again."); }
      finally { mfaBtn.disabled = false; mfaBtn.textContent = "Verify"; }
    });
    $("mfa-back").addEventListener("click", () => backToPassword());

    // ---------- required setup during sign-in ----------
    startEnroll = async () => {
      const { res, data } = await postJson("/api/auth/mfa/setup");
      if (!res.ok) { backToPassword(data.error || "Could not start the setup. Sign in again."); return; }
      $("enroll-qr").src = data.qr;
      $("enroll-secret").textContent = (data.secret || "").replace(/(.{4})/g, "$1 ").trim();
      enrollForm.code.value = "";
      showStep("enroll", "Set up two-step sign-in");
      enrollForm.code.focus();
    };
    enrollForm.addEventListener("submit", async e => {
      e.preventDefault();
      enrollErr.hidden = true;
      const code = enrollForm.code.value.trim();
      if (!code) { errorIn(enrollErr, "Enter the 6-digit code your app shows."); enrollForm.code.focus(); return; }
      enrollBtn.disabled = true;
      try {
        const { res, data } = await postJson("/api/auth/mfa/setup/confirm", { code });
        if (res.ok) { showRecovery(data.recoveryCodes || []); return; }
        if (data.code === "challenge_expired") { backToPassword(data.error); return; }
        errorIn(enrollErr, data.error || "That code did not work. Try again.");
        enrollForm.code.value = ""; enrollForm.code.focus();
      } catch { errorIn(enrollErr, "Could not reach the server. Try again."); }
      finally { enrollBtn.disabled = false; }
    });
    $("enroll-back").addEventListener("click", () => backToPassword());
    const showRecovery = codes => {
      recoveryList.replaceChildren(...codes.map(c => { const li = document.createElement("li"); li.textContent = c; return li; }));
      showStep("recovery", "Two-step sign-in is on");
      $("recovery-done").focus();
    };
    $("recovery-copy").addEventListener("click", async e => {
      const text = [...recoveryList.children].map(li => li.textContent).join("\n");
      try { await navigator.clipboard.writeText(text); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select and copy them"; }
    });
    $("recovery-done").addEventListener("click", () => { location.href = "/"; });
  }

  // ---------- forgot password (shown only when the server says email reset is on) ----------
  // A reset link lands here as /login#reset=<token>. The token is read once and taken out of the address bar.
  let resetToken = "";
  try {
    const m = /^#reset=([A-Za-z0-9_%-]{20,200})$/.exec(location.hash || "");
    if (m) { resetToken = decodeURIComponent(m[1]); history.replaceState(null, "", location.pathname + location.search); }
  } catch (e) { /* old browser */ }
  if (forgotBtn && forgotForm && resetForm) {
    const forgotErr = $("forgot-error"), forgotSubmit = $("forgot-btn"), resetErr = $("reset-error"), resetSubmit = $("reset-btn");
    fetch("/api/auth/options", { credentials: "same-origin" }).then(r => r.ok ? r.json() : null).then(o => {
      if (o && o.passwordReset) forgotBtn.hidden = false;
    }).catch(() => {});
    forgotBtn.addEventListener("click", () => {
      forgotErr.hidden = true;
      forgotForm.email.value = form.email.value.trim();
      forgotForm.email.disabled = false; forgotSubmit.hidden = false;
      $("forgot-intro").textContent = "Enter the email you sign in with. We'll send a link to choose a new password. It works once and expires in 30 minutes.";
      showStep("forgot", "Reset your password");
      forgotForm.email.focus();
    });
    $("forgot-back").addEventListener("click", () => backToPassword());
    forgotForm.addEventListener("submit", async e => {
      e.preventDefault();
      forgotErr.hidden = true;
      const email = forgotForm.email.value.trim();
      if (!email) { errorIn(forgotErr, "Enter your email."); forgotForm.email.focus(); return; }
      forgotSubmit.disabled = true;
      try {
        if (!csrf) await getToken();
        const { res, data } = await postJson("/api/auth/password-reset/request", { email });
        if (!res.ok) { errorIn(forgotErr, data.error || "Could not send the link. Try again."); return; }
        // Same answer whether or not the address has an account, so the page never says which.
        $("forgot-intro").textContent = data.message || "If that email belongs to an account here, a reset link is on its way.";
        forgotForm.email.disabled = true; forgotSubmit.hidden = true;
        $("forgot-back").focus();
      } catch { errorIn(forgotErr, "Could not reach the server. Try again."); }
      finally { forgotSubmit.disabled = false; }
    });
    $("reset-back").addEventListener("click", () => { resetToken = ""; backToPassword(); });
    resetForm.addEventListener("submit", async e => {
      e.preventDefault();
      resetErr.hidden = true;
      const pw = resetForm.newPassword.value, again = resetForm.confirm.value;
      if (!pw) { errorIn(resetErr, "Enter a new password."); resetForm.newPassword.focus(); return; }
      if (pw !== again) { errorIn(resetErr, "The two passwords don't match."); resetForm.confirm.value = ""; resetForm.confirm.focus(); return; }
      resetSubmit.disabled = true;
      try {
        if (!csrf) await getToken();
        const { res, data } = await postJson("/api/auth/password-reset/complete", { token: resetToken, newPassword: pw });
        if (res.ok) {
          resetToken = "";
          resetForm.newPassword.value = ""; resetForm.confirm.value = "";
          showStep("password", "Sign in");
          errBox.hidden = true;
          const note = $("login-idle");
          if (note) { note.textContent = "Your password is changed. Sign in with the new one."; note.hidden = false; }
          form.email.focus();
          return;
        }
        if (data.code === "reset_expired") { resetToken = ""; backToPassword(data.error); return; }
        errorIn(resetErr, (data.fields && data.fields.newPassword) || data.error || "Could not set the password. Try again.");
        resetForm.newPassword.focus();
      } catch { errorIn(resetErr, "Could not reach the server. Try again."); }
      finally { resetSubmit.disabled = false; }
    });
    if (resetToken) { showStep("reset", "Choose a new password"); resetForm.newPassword.focus(); }
  }

  const getToken = async () => {
    const res = await fetch("/api/auth/csrf", { credentials: "same-origin" });
    csrf = (await res.json()).csrfToken;
  };
  getToken().catch(() => showError("Could not reach the server. Check that it is running, then reload."));

  // The typed credentials were never checked, so this is not a sign-in: the user picks between the existing session and switching accounts.
  const showSignedIn = me => {
    sessionCsrf = me.csrfToken || "";
    const who = (me.user && (me.user.name || me.user.email)) || "another account";
    sessionMsg.textContent = `You're already signed in as ${who}. Continue, or sign out to switch accounts.`;
    showStep("session");
    continueBtn.focus();
  };
  let continueTo = "/";
  continueBtn.addEventListener("click", () => { location.href = continueTo; });
  signOutBtn.addEventListener("click", async () => {
    signOutBtn.disabled = continueBtn.disabled = true;
    const res = await fetch("/api/auth/logout", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": sessionCsrf },
      body: "{}"
    }).catch(() => null);
    // A fresh /login sets a new pre-login token, so the next sign-in starts clean.
    if (res && res.ok) { location.href = "/login"; return; }
    sessionMsg.textContent = "Could not sign out. Reload the page and try again.";
    signOutBtn.disabled = continueBtn.disabled = false;
  });

  form.addEventListener("submit", async e => {
    e.preventDefault();
    errBox.hidden = true;
    const email = form.email.value.trim(), password = form.password.value;
    if (!email || !password) { showError("Enter your email and password."); (email ? form.password : form.email).focus(); return; }
    btn.disabled = true; btn.textContent = "Signing in…";
    const post = () => fetch("/api/auth/login", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ email, password })
    });
    const isCsrf = (res, data) => res.status === 403 && data.code === "csrf";
    try {
      if (!csrf) await getToken();
      let res = await post();
      let data = await res.json().catch(() => ({}));
      // A sign-in in another tab clears this tab's pre-login cookie, so the token can be stale: fetch a fresh one and try once more.
      if (isCsrf(res, data)) {
        await getToken();
        res = await post();
        data = await res.json().catch(() => ({}));
      }
      if (res.ok && data.mfaRequired && mfaForm) { form.password.value = ""; mfaForm.code.value = ""; showStep("mfa", "Two-step sign-in"); mfaForm.code.focus(); btn.disabled = false; btn.textContent = "Sign in"; return; }
      if (res.ok && data.mfaSetupRequired && startEnroll) { form.password.value = ""; btn.disabled = false; btn.textContent = "Sign in"; await startEnroll(); return; }
      if (res.ok) { location.href = "/"; return; }
      // Still refused while a session exists: the server checks against that session's token, so this browser is already signed in.
      if (isCsrf(res, data)) {
        const me = await fetch("/api/auth/me", { credentials: "same-origin" }).catch(() => null);
        const meData = me && me.ok ? await me.json().catch(() => null) : null;
        if (meData && meData.user) {
          form.password.value = "";
          btn.disabled = false; btn.textContent = "Sign in";
          showSignedIn(meData);
          return;
        }
      }
      showError(data.error || "Sign-in failed. Try again.");
      // The lockout rule matters once a sign-in has failed, not before.
      const note = document.getElementById("login-lock-note");
      if (note) note.hidden = false;
      form.password.value = "";
      form.password.focus();
    } catch (err) {
      showError("Could not reach the server. Check that it is running and try again.");
    }
    btn.disabled = false; btn.textContent = "Sign in";
  });
})();
