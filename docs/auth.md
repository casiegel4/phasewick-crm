# Sign-in security: MFA, single sign-on and passwords

Phasewick has three ways to sign in, and they work the same in the Node app (`app/`) and the Cloudflare Worker (`worker/`):

- **Password**, as before.
- **Password plus an authenticator-app code (MFA).** Anyone can turn this on under **Account security** in the account menu. An Admin can require it for everyone.
- **Single sign-on (SSO)** with your organization's identity provider over OpenID Connect (OIDC). This works with Microsoft Entra ID, Okta and Google Workspace, and with any other standard OIDC provider.

Everything is set with environment variables (secrets for the values marked secret), so moving to IQ Sig's own server later means setting the same variables there. No code changes are needed.

This is built to fit NIST SP 800-171 / CMMC Level 2 expectations for identification and authentication: multi-factor sign-in (3.5.3), replay-resistant codes (3.5.4), hashed one-time recovery codes (3.5.10), lockout after failed attempts (3.1.8), and an audit trail of sign-in and security events (3.3.1). Meeting those controls also depends on how the server, network and identity provider are run, so treat this as the application's part of the work, not a full assessment.

## Before real data goes in

1. **Set `MFA_ENCRYPTION_KEY`** (secret). Authenticator secrets are encrypted at rest with AES-256-GCM using this key. Without it they are stored unencrypted, which is fine only for the fictional data the app has today. Settings > Security shows a warning while the key is missing. Make a key with:

   ```
   openssl rand -base64 32
   ```

   Keep it with your other secrets and back it up. If the key is lost or changed, existing MFA setups stop working and an Admin has to use **Reset MFA** for each person. Secrets saved before the key was set are encrypted the next time they are used.
2. **Turn MFA on for your own Admin account**, then turn on **Settings > Security > Require MFA** (or set up SSO and require it).
3. **Serve the app over HTTPS** and set `PUBLIC_URL` to its https origin.

## MFA (authenticator app)

- **Setting it up.** Account security shows a QR code for any authenticator app (Microsoft Authenticator, Google Authenticator, 1Password and others). The person enters the 6-digit code it shows to confirm, then gets **10 recovery codes**, shown once. Each recovery code signs in once. Only SHA-256 hashes of them are stored.
- **Signing in.** After a correct password, the sign-in page asks for the code. A recovery code also works there. Codes are 30-second TOTP codes (RFC 6238, SHA-1, 6 digits), with one step of clock drift allowed either way, and a code can never be used twice.
- **Limits.** Wrong codes count toward the same lockout as wrong passwords (5 failures locks the account for 15 minutes). One sign-in attempt allows 5 wrong codes and lasts 5 minutes. Code checks are also rate-limited per IP.
- **Required MFA.** When an Admin turns on **Require MFA**, everyone who signs in with a password and has no MFA yet must set it up before they get in, and password-only sessions are signed out right away. The Admin must have MFA on first, so they cannot lock themselves out.
- **Lost phone.** The person uses a recovery code, then makes new ones under Account security. If they have none left, an Admin uses **Reset MFA** on the Users page after checking it's really them. That signs them out everywhere. If MFA is required, they set it up again at their next sign-in.
- **Turning it off** asks for the password and a current code, and isn't allowed while MFA is required.

## Confirming it's you before sensitive actions

An open session alone cannot do these. The person must have given their current password in the same session within the last 10 minutes, or an MFA code (or recovery code) if MFA is on:

- resetting another user's password or MFA;
- changing a role, or adding a user whose role can manage users, reset passwords or back up;
- changing or resetting role permissions;
- changing Settings > Security;
- downloading or restoring a backup, including the check of a backup file.

AI and other API keys are not on this list because the app has no screen or route that changes them. They are server secrets.

- **How it works.** The server answers 403 with `code: "step_up_required"` and a `method` (`password`, `mfa` or `signin`). The page asks, sends `POST /api/account/step-up`, and repeats the request. The time is kept on the session (`sessions.stepped_up_at`, migration 048), so another browser is asked separately.
- **Limits.** Wrong answers are logged, count toward the account lockout, and are rate-limited per user.
- **MFA set up in the open session does not count** until the next sign-in; the password is asked instead. Otherwise someone at an unlocked computer could enroll their own phone and pass.
- **SSO accounts with no password and no MFA here** need an SSO sign-in from the last 10 minutes.
- **Your own account.** **Reset password** and **Reset MFA** refuse the Admin's own account, the account owner included. Use Account security. Keep at least two Admins: when MFA is required, a lone Admin who loses both their phone and their recovery codes needs whoever runs the server.

## Single sign-on (OIDC)

The app uses the authorization code flow with PKCE (S256), `state` and `nonce`. It reads the provider's discovery document and keys, and checks the ID token's signature (RS256, PS256 or ES256), issuer, audience, expiry and nonce before signing anyone in.

### Settings

| Variable | Needed | What it does |
|---|---|---|
| `OIDC_ISSUER` | yes | The provider's issuer URL (https). Discovery is read from `<issuer>/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | yes | The app registration's client ID. |
| `OIDC_CLIENT_SECRET` | yes, secret | The app registration's client secret. |
| `OIDC_REDIRECT_URI` | if no `PUBLIC_URL` | Defaults to `PUBLIC_URL` + `/api/auth/sso/callback`. Register this exact URL with the provider. |
| `OIDC_PROVIDER_NAME` | no | The button reads "Sign in with ..." (default "SSO"), for example `Microsoft` or `Okta`. |
| `OIDC_SCOPES` | no | Default `openid email profile`. |
| `OIDC_ALLOWED_DOMAINS` | recommended | Comma-separated email domains allowed to sign in, for example `iqsig.com`. |
| `OIDC_JIT_PROVISIONING` | no | `1` adds people on their first SSO sign-in. Off by default: an Admin adds them first, and SSO links to the account with the same email. |
| `OIDC_DEFAULT_ROLE` | no | The role for people added on first sign-in. Default `Viewer`. |
| `OIDC_ROLE_CLAIM` and `OIDC_ROLE_MAP` | no | Sets roles from the provider on every SSO sign-in, for example `OIDC_ROLE_CLAIM=groups` and `OIDC_ROLE_MAP=CRM-Admins=Admin,CRM-Editors=Editor`. The highest matching role wins. People with no matching value keep their role. The app never removes the last active Admin. |
| `OIDC_EMAIL_CLAIM` | no | Which claim holds the email. Default `email` (Entra may need `preferred_username`). |
| `OIDC_TOKEN_AUTH` | no | `client_secret_post` (default) or `client_secret_basic`. |
| `OIDC_REQUIRE_MFA_CLAIM` | no | `1` refuses SSO sign-ins whose ID token does not list `mfa` in `amr`. Check that your provider sends it before turning this on (Okta does; Google does not). Usually it is better to require MFA in the provider's own policy. |
| `SSO_REQUIRED` | no | `1` turns off password sign-in for everyone except Admins, whose password sign-in always needs MFA. This keeps a break-glass way in if the provider is down. |

Settings > Security shows the SSO settings the server is using, or what is missing. SSO is set only on the server on purpose, so a mistake on a web page cannot lock everyone out.

### Choosing a provider for CUI

Once the CRM holds CUI, the identity provider is part of the system that protects it, so it needs a government-grade tenant. Confirm the choice with your assessor:

- **Microsoft Entra ID in GCC High:** the usual choice for defense contractors that already use Microsoft 365. The issuer is on `login.microsoftonline.us` instead of `.com`.
- **Okta for Government (Moderate or High):** a good fit if IQ Sig already uses Okta or doesn't run Microsoft 365. It uses your organization's own Okta for Government domain.
- **Google Workspace:** fine for fictional data and testing. Ask your assessor before relying on it for CUI.

The app is the same for all three. Only the `OIDC_*` settings change.

### Microsoft Entra ID

1. Entra admin center > App registrations > New registration. Supported account types: this organization only. Redirect URI: Web, `https://<your host>/api/auth/sso/callback`.
2. Certificates & secrets > New client secret. Put the value in `OIDC_CLIENT_SECRET`.
3. `OIDC_ISSUER=https://login.microsoftonline.com/<tenant id>/v2.0` (use the tenant ID, not `common`), `OIDC_CLIENT_ID=<application id>`, `OIDC_PROVIDER_NAME=Microsoft`. In GCC High, register the app in the Entra admin center for US Government and use `https://login.microsoftonline.us/<tenant id>/v2.0`.
4. If the `email` claim is empty for your users, add it under Token configuration, or set `OIDC_EMAIL_CLAIM=preferred_username`.
5. For roles, add a groups claim (Token configuration) and map group object IDs, or define App roles and use `OIDC_ROLE_CLAIM=roles`.
6. Require MFA with a Conditional Access policy for this app.

### Okta

1. Applications > Create App Integration > OIDC, Web Application. Sign-in redirect URI: `https://<your host>/api/auth/sso/callback`. Grant type: Authorization Code.
2. `OIDC_ISSUER=https://<your org>.okta.com` (or your custom authorization server's issuer), plus the client ID and secret. `OIDC_PROVIDER_NAME=Okta`.
3. For roles, add a `groups` claim to the ID token (filter to your CRM groups) and set `OIDC_ROLE_CLAIM=groups`.

### Google Workspace

1. Google Cloud console > APIs & Services > Credentials > Create OAuth client ID, type Web application. Authorized redirect URI: `https://<your host>/api/auth/sso/callback`. Set the consent screen to Internal.
2. `OIDC_ISSUER=https://accounts.google.com`, plus the client ID and secret, `OIDC_PROVIDER_NAME=Google`.
3. Set `OIDC_ALLOWED_DOMAINS` to your Workspace domain. Google's issuer serves every Google account, so this setting is what keeps others out.
4. Google does not send group claims, so set roles on the Users page.

### SAML

Not built. All three providers above support OIDC, which is the simpler and safer protocol. SAML can be added later if a customer requires it.

## Passwords

Everyone with a password can change it under **Account security**. They need the current one, the new one must pass the usual rules, and their other sessions are signed out. People added by SSO have no password.

## Audit log

These are written to the activity log, which can't be edited or deleted:

- sign-ins, with the method (password, MFA or SSO)
- failed sign-ins, wrong MFA codes and SSO failures included, with the reason
- lockouts
- MFA turned on, turned off or reset by an Admin
- recovery codes used or renewed
- password changes
- SSO accounts linked or added on first sign-in, and roles changed from the provider
- the Require MFA setting changing

## What is stored

- `users`:
  - `mfa_secret` (encrypted with `MFA_ENCRYPTION_KEY`)
  - `mfa_pending_secret` (during setup)
  - `mfa_last_step` (the replay guard)
  - `mfa_enabled_at`
  - `sso_issuer` and `sso_subject` (the provider's ID for the person)
  - `password_changed_at`
- `mfa_recovery_codes`: SHA-256 hashes only.
- `auth_challenges`: the five-minute step between a correct password and the code. Only a hash of its cookie is stored.
- `sso_states`: one row per SSO sign-in in progress, deleted when the provider sends the person back.
- `sessions.auth_method`: how each session signed in.

Backups never include MFA secrets, recovery codes, challenges or SSO states.
