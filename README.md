# Phasewick

Phasewick is a custom, in-house CRM for IQ Sig: partner and contact tracking, follow-up reminders, an opportunity pipeline with match scoring, and a respond-by queue for RFIs and solicitations.

**Status:** early. `demo/` is a clickable prototype on fictional data. `app/` is the real Phase 1 app (in progress). See `docs/build-plan.md` for the stack, what is real versus mock in each phase, and the first milestone.

## Run the demo

Open `demo/index.html` in a browser. No server, no network calls. Everything is fictional.

## Run the real app

The real app lives in `app/`: a small server with logins, roles, a dashboard, the pipeline with match scoring, a Respond-by queue, partners, CSV import and an activity log, all on fictional sample data. Step-by-step instructions for running it on your own computer, written for non-technical readers, are in [app/README.md](app/README.md) under "How to run it". What works and what is not done yet is tracked in [app/BUILD-NOTES.md](app/BUILD-NOTES.md).

## Sign-in security

MFA with an authenticator app, single sign-on (Microsoft Entra ID, Okta, Google Workspace and other OIDC providers) and self-service password change are built in and set with environment variables. Setup, the settings and what to do before real data goes in are in [docs/auth.md](docs/auth.md).

## Server hardening

CUI mode (refuses to run without the encryption key, keeps AI off, shows a sign-in notice), idle sign-out, real visitor addresses behind a proxy and scheduled encrypted backups are set with environment variables. All are off until set. See [docs/security.md](docs/security.md). CI runs both test suites on every pull request.

## Integrations and contracts

A SAM.gov opportunities feed and a GovWin placeholder live under Settings > Integrations. Both stay off until an Admin sets their keys on the server. Contracts and task orders sit on pursuit and partner pages. Setup, settings and limits are in [docs/integrations.md](docs/integrations.md).

## Never commit

This repo is private, but these still never go in:

- Passwords, API keys (including any SAM.gov key), tokens, or `.env` files
- Any real IQ Sig, Ray Mack, or partner data (contacts, opportunities, exports, CSV imports)
- Database files

The `.gitignore` blocks the common cases. If in doubt, leave it out.

## Costs

Everything here is free and open source. Nothing is deployed or paid for without the owner's approval.
