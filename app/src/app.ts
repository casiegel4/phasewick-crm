import path from "node:path";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { APP_ROOT, type Config } from "./config.js";
import type { DB } from "./db.js";
import { DUMMY_HASH, hashPassword, passwordProblem, randomToken, safeEqual, setStrictPasswords, sha256, verifyPassword } from "./security.js";
import { activityScope, logActivity, seesAllActivity, type Actor } from "./activity.js";
import { IDLE_HEADER, idleExpired, idleSignedOutMessage, shouldTouch } from "./hardening.js";
import { OWNER_DEACTIVATE_MSG, OWNER_DEMOTE_MSG, OWNER_FLAG_MSG, OWNER_MUTATE_MSG, demotesOwner, isProtectedOwnerTarget, sendsOwnerFlag } from "./owner.js";
import { isQaAccount, lockdownBlocks, QA_DEACTIVATE_MSG } from "./qa-accounts.js";
import { COLLECTIONS, ROLES, applyRecordEdit, can, canEditProfile, cleanInput, withoutServerFields, stampNewPursuit, getOne, insert, list, deleteRecordLogged, seesPursuit, ownerIdsFor, ownerNames, type Collection, type Role, type SessionUser } from "./records.js";
import { CONTRACT_TYPES, PLACEHOLDER_TYPES, stageSet } from "./pipeline.js";
import { effectiveCaps, resolveCaps } from "./permissions.js";
import { buildPreview, importTargets, commitImport, findImportBatch, listImportBatches, undoImport, type ImportKind } from "./importer.js";
import { buildLinkedinPreview, checkContactConnectedOn, checkContactLinkedinUrl, commitLinkedinImport, enrichContactsWithLinkedin, LINKEDIN_TARGETS } from "./linkedin.js";
import { createLoginLimiter } from "./rate-limit.js";
import { toCsv } from "./csv.js";
import { listAssignees, listFollowups, listResponses, registerFeatureRoutes } from "./features.js";
import { registerPartnerRoutes, reminderDays, syncAgreementFollowups, withPartnerStats } from "./partners.js";
import { registerBackupRoutes } from "./backup.js";
import { isLastActiveAdmin, isSensitiveRole, registerAdminRoutes } from "./admin.js";
import { exportColumns, registerCustomFieldRoutes } from "./custom.js";
import { listSavedSearches, registerSavedSearchRoutes } from "./saved-searches.js";
import { registerDashboardRoutes } from "./dashboards.js";
import { registerPipelineHistoryRoutes } from "./pipeline-history.js";
import { aiKeyFromEnv, aiRoleOk, aiStatus, loadAiConfig, registerAiRoutes, type AiDeps } from "./ai.js";
import { registerAiScoreRoute, withAiSuggestions } from "./ai-score.js";
import { registerSearchRoutes } from "./search.js";
import { logAiAssist } from "./ai-notice.js";
import { getProfile, withScores } from "./scoring.js";
import { fileVersion, renderPage, versionPublicAssets, type HtmlPage } from "./pages.js";
import { staticCacheControl } from "./static-cache.js";
import { brandAssetsFor, brandWhatsNew } from "./brand.js";
import { loadWhatsNew } from "./whats-new.js";
import { createAuthFlow, securityColumns } from "./auth-flow.js";
import { loadAuthConfig, type AuthConfig } from "./oidc.js";
import { contractsFor, listContracts, registerContractRoutes } from "./contracts.js";
import { registerIntegrationRoutes } from "./integrations.js";
import { loadSamConfig, type SamDeps } from "./sam.js";
import { govwinFromEnv, type GovwinDeps } from "./govwin.js";
import { registerFinancialsRoutes } from "./financials.js";
import { registerRoadmapRoutes } from "./roadmap.js";
import { registerProposalRoutes } from "./proposals.js";
import { seedBrandProposalTemplate } from "./default-proposal-template.js";
import { brandLayerFor, registeredBrandLayers } from "./brand-layer.js";
// Node composition root: registers every brand layer (app/src/brands/). Shared modules reach them only via brand-layer.ts.
import "./brands/index.js";
import { registerAiImportRoute } from "./ai-import.js";
import { registerAiReportOrganizeRoute } from "./ai-report.js";
import { registerAiAssistantRoute } from "./ai-assistant.js";
import { registerCompanyProfileRoutes } from "./company-profile.js";
import { enrichContactsWithClient, enrichPursuitsWithClient, listVisibleClientsMinimal, registerClientRoutes, siloContacts, validateContactClientId, validatePursuitClientId } from "./clients.js";
import { registerClientFileRoutes } from "./client-files.js";
import { sendWelcomeEmail, type Mailer, type WelcomeAssets, type WelcomeDeps } from "./welcome-email.js";
import { passwordResetAvailable, registerNotificationPrefs, registerPasswordReset } from "./notify-email.js";
import { registerManualRoutes, type EmbeddedManual } from "./manual.js";

const SID = "iqsig_sid";
const PRE_CSRF = "iqsig_csrf";
const PUBLIC_DIR = path.join(APP_ROOT, "public");

const actorOf = (req: FastifyRequest): Actor => ({ id: req.user?.id ?? null, email: req.user?.email ?? "", ip: req.ip });
const today = () => new Date().toISOString().slice(0, 10);

const passwordChangeAllowed = (path: string) =>
  path === "/api/auth/me" || path === "/api/auth/csrf" || path === "/api/auth/logout"
  || path === "/api/account/password" || path === "/api/account/security"
  || path.startsWith("/api/account/mfa/") || path.startsWith("/api/auth/mfa/");

export async function buildApp(config: Config, db: DB, extra: { ai?: Partial<AiDeps>; auth?: Partial<AuthConfig>; fetch?: typeof fetch; sam?: Partial<SamDeps>; govwin?: Partial<GovwinDeps>; mailer?: Mailer; loadAssets?: () => WelcomeAssets | Promise<WelcomeAssets> | undefined; loadManual?: () => EmbeddedManual | undefined; waitUntil?: (p: Promise<unknown>) => void } = {}): Promise<FastifyInstance> {
  setStrictPasswords(config.strictPasswords);
  if (config.requireMfa) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('require_mfa', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  }
  // The active brand layer's company proposal outline, if it has one (seeded once).
  seedBrandProposalTemplate(db, config);
  // One AI provider and model per site, fixed by AI_PROVIDER and AI_MODEL; the key comes from the matching env secret.
  const ai: AiDeps = {
    config: loadAiConfig(process.env), apiKey: () => aiKeyFromEnv(process.env), fetch: (...a) => globalThis.fetch(...a), ...extra.ai
  };
  const auth: AuthConfig = { ...loadAuthConfig(process.env, config.publicUrl), ...extra.auth };
  const sam: SamDeps = { config: loadSamConfig(process.env), apiKey: () => process.env.SAM_GOV_API_KEY, fetch: (...a) => globalThis.fetch(...a), ...extra.sam };
  const govwin: GovwinDeps = { credentials: govwinFromEnv(process.env), ...extra.govwin };
  const welcome: WelcomeDeps = { mailer: extra.mailer, loadAssets: extra.loadAssets };
  // trustProxy may be a hop count or an address list (TRUST_PROXY); Fastify takes both, but its overloads only infer the boolean form.
  const app = Fastify({ logger: config.logLevel === "silent" ? false : { level: config.logLevel }, bodyLimit: 6 * 1024 * 1024, trustProxy: config.trustProxy as boolean });
  await app.register(cookie);
  // Static files (scripts, styles, /brand/*) are public, so the sign-in page can load them.
  // App HTML pages carry {{APP_NAME}} placeholders, so they are only served through renderPage; plain HTML under /brand/ is fine.
  const staticAllowed = (p: string) => {
    const n = path.posix.normalize(p);
    return !n.endsWith(".html") || n.startsWith("/brand/");
  };
  // Pages link static files with ?v=<content hash>; those URLs are cached for a year. Any other URL revalidates on every use (ETag).
  // Brand layers' public/ folders are served at the site root after app/public (a shared file always wins). In Node
  // every layer is registered, so local runs and tests can serve either brand; the Worker embeds only its own.
  const brandPublicDirs = registeredBrandLayers().flatMap(l => (l.publicDir ? [l.publicDir] : []));
  await app.register(fastifyStatic, { root: [PUBLIC_DIR, ...brandPublicDirs], index: false, wildcard: true, allowedPath: staticAllowed, cacheControl: false, setHeaders: (reply, file) => { reply.header("Cache-Control", staticCacheControl(reply.request.url, file, fileVersion(file))); } });
  const sendPage = (reply: FastifyReply, page: HtmlPage) => reply.header("Cache-Control", "no-store").type("text/html; charset=utf-8").send(renderPage(page, config));

  const cookieOpts = { httpOnly: true, sameSite: "strict" as const, secure: config.cookieSecure, path: "/" };

  // ---------- security headers ----------
  app.addHook("onSend", async (req, reply, payload) => {
    // Keep a stricter CSP if a route already set one (e.g. client-file inline sandbox).
    if (!reply.getHeader("Content-Security-Policy")) {
      reply.header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    }
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    reply.header("X-Robots-Tag", "noindex, nofollow");
    if (config.cookieSecure) reply.header("Strict-Transport-Security", "max-age=31536000");
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  // ---------- session + CSRF ----------
  const idleSignedOut = new WeakSet<FastifyRequest>();
  const loadSession = (req: FastifyRequest) => {
    req.user = null; req.session = null;
    const token = req.cookies[SID];
    if (!token) return;
    const tokenHash = sha256(token);
    const row = db.prepare(`SELECT s.csrf_token, s.expires_at, s.auth_method, s.created_at, s.last_seen_at, u.id, u.email, u.name, u.role, u.active, u.is_owner, u.must_change_password FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenHash) as any;
    if (!row) return;
    const now = Date.now();
    if (row.expires_at < now || !row.active || lockdownBlocks(config, row.email)) { db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash); return; }
    // Idle sign-out (SESSION_IDLE_MINUTES, on by default in CUI mode): a session nobody has used for that long ends here.
    if (idleExpired(row, now, config.sessionIdleMinutes)) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
      logActivity(db, { id: row.id, email: row.email, ip: req.ip }, "logout", "user", String(row.id), `Signed out after ${config.sessionIdleMinutes} minutes without activity`);
      idleSignedOut.add(req);
      return;
    }
    if (shouldTouch(row, now, req.headers[IDLE_HEADER], config.sessionIdleMinutes)) db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(now, tokenHash);
    req.user = { id: row.id, email: row.email, name: row.name, role: row.role, caps: resolveCaps(db, row.role), isOwner: row.is_owner === 1, mustChangePassword: row.must_change_password === 1, ownerIds: ownerIdsFor(db, row) };
    req.session = { tokenHash, csrf: row.csrf_token, method: row.auth_method };
  };

  app.decorateRequest("user", null);
  app.decorateRequest("session", null);
  app.addHook("onRequest", async (req, reply) => {
    loadSession(req);
    const urlPath = req.url.split("?")[0];
    if (req.user?.mustChangePassword && urlPath.startsWith("/api/") && !passwordChangeAllowed(urlPath)) {
      return reply.code(403).send({ error: "Change your password before using the CRM.", code: "password_change_required" });
    }
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return;
    const header = String(req.headers["x-csrf-token"] || "");
    const expected = req.session ? req.session.csrf : req.cookies[PRE_CSRF] || "";
    if (!header || !expected || !safeEqual(header, expected)) {
      return reply.code(403).send({ error: "Your session form token is missing or expired. Reload the page and try again.", code: "csrf" });
    }
  });

  const requireUser = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user && idleSignedOut.has(req)) return reply.code(401).send({ error: idleSignedOutMessage(config.sessionIdleMinutes), code: "idle" });
    if (!req.user) return reply.code(401).send({ error: "Please sign in." });
  };
  const deny = (reply: FastifyReply, msg = "Your role does not allow this.") => reply.code(403).send({ error: msg, code: "forbidden" });
  const authFlow = createAuthFlow(db, {
    requireUser, deny, actorOf, config, auth, fetch: extra.fetch ?? ((...a) => globalThis.fetch(...a)),
    hashPassword, verifyPassword, dummyHash: () => DUMMY_HASH, randomToken, sha256, safeEqual, passwordProblem,
    cookies: { sid: SID, preCsrf: PRE_CSRF, opts: cookieOpts },
    passwordReset: passwordResetAvailable(config, extra.mailer)
  });
  const { stepUpDenied } = authFlow;
  // "Forgot password?" (PASSWORD_RESET_ENABLED) and each person's morning follow-up email switch. Both stay inert
  // until a mail sender is configured; see notify-email.ts.
  registerPasswordReset(app, db, config, {
    mailer: extra.mailer, waitUntil: extra.waitUntil, hashPassword, passwordProblem, randomToken, sha256,
    passwordAllowed: u => !(auth.ssoRequired && auth.oidc && u.role !== "Admin")
  });
  registerNotificationPrefs(app, db, config, { requireUser, mailer: extra.mailer });

  // ---------- pages ----------
  app.get("/", async (req, reply) => (req.user ? sendPage(reply, "index.html") : reply.redirect("/login")));
  app.get("/login", async (req, reply) => {
    if (req.user) return reply.redirect("/");
    reply.setCookie(PRE_CSRF, req.cookies[PRE_CSRF] || randomToken(24), cookieOpts);
    return sendPage(reply, "login.html");
  });
  app.get("/logout", async (_req, reply) => sendPage(reply, "logout.html"));
  const brand = brandAssetsFor();
  app.get("/favicon.ico", async (_req, reply) => reply.sendFile(brand.faviconIco.slice(1)));
  app.get("/robots.txt", async (_req, reply) => reply.type("text/plain; charset=utf-8").send("User-agent: *\nDisallow: /\n"));
  app.get("/healthz", async () => ({ ok: true }));
  app.get("/api/app-info", async () => ({ appName: config.appName, demoMode: config.demoMode }));
  registerManualRoutes(app, config, { loadManual: extra.loadManual, versionAssets: versionPublicAssets });

  // ---------- auth ----------
  const loginLimiter = createLoginLimiter(() => config.loginRateLimit, () => config.loginRateWindowMs);
  const rateLimited = (ip: string) => loginLimiter.hit(ip);

  app.get("/api/auth/csrf", async (req, reply) => {
    const token = req.cookies[PRE_CSRF] || randomToken(24);
    reply.setCookie(PRE_CSRF, token, cookieOpts);
    return { csrfToken: token };
  });

  app.post("/api/auth/login", async (req, reply) => {
    if (rateLimited(req.ip)) return reply.code(429).send({ error: "Too many sign-in attempts. Wait a minute and try again." });
    const body = (req.body || {}) as any;
    const email = String(body.email || "").trim().toLowerCase().slice(0, 200);
    const password = String(body.password || "").slice(0, 256);
    const generic = "Email or password is incorrect.";
    const user = db.prepare("SELECT * FROM users WHERE lower(email) = ?").get(email) as any;
    const now = Date.now();
    if (user && user.locked_until && user.locked_until > now) {
      await verifyPassword(password, DUMMY_HASH);
      logActivity(db, { id: user.id, email: user.email, ip: req.ip }, "failed_login", "user", String(user.id), "Sign-in refused: account locked");
      const mins = Math.ceil((user.locked_until - now) / 60000);
      return reply.code(423).send({ error: `This account is locked after too many failed attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}.` });
    }
    const ok = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok || !user.active || lockdownBlocks(config, user.email)) {
      // One atomic UPDATE counts the failure and trips the lock, so parallel bad logins cannot overwrite each other's count.
      if (user) authFlow.recordFailure(user, req.ip, now);
      logActivity(db, { id: user?.id ?? null, email, ip: req.ip }, "failed_login", "user", user ? String(user.id) : "", user && !user.active ? "Failed sign-in: account deactivated" : "Failed sign-in");
      return reply.code(401).send({ error: generic });
    }
    // A session now, or a second step first (an MFA code, or MFA setup when it is required). See auth-flow.ts.
    return authFlow.passwordAccepted(req, reply, user, now);
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.session) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.session.tokenHash);
      logActivity(db, actorOf(req), "logout", "user", String(req.user!.id), "Signed out");
    }
    reply.clearCookie(SID, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: requireUser }, async req => ({ user: { id: req.user!.id, email: req.user!.email, name: req.user!.name, role: req.user!.role, isOwner: seesAllActivity(req.user!), mustChangePassword: !!req.user!.mustChangePassword }, csrfToken: req.session!.csrf, idleMinutes: config.sessionIdleMinutes, capabilities: effectiveCaps(req.user!), permissions: {
    create: can.create(req.user!), export: can.export(req.user!), import: can.import(req.user!), editProfile: canEditProfile(req.user!), viewActivity: can.viewActivity(req.user!), manageUsers: can.manageUsers(req.user!),
    useAi: aiRoleOk(req.user!)
  } }));

  // ---------- CRM records ----------
  app.get("/api/bootstrap", { preHandler: requireUser }, async req => {
    const { enabled, model, canUse } = aiStatus(req.user!, ai);
    const assignees = listAssignees(db);
    const st = stageSet();
    const pursuitsBase = withAiSuggestions(db, withScores(db, list(db, COLLECTIONS.pursuits).filter(p => seesPursuit(req.user!, p))));
    const pickable = new Set(assignees.map(u => String(u.id))), names = ownerNames(db);
    const pastOwners = [...new Set(pursuitsBase.map((p: any) => String(p.owner || "")))].filter(id => /^\d+$/.test(id) && !pickable.has(id) && names.has(id)).map(id => ({ id, name: names.get(id)! }));
    return {
      team: db.prepare("SELECT id, name, role FROM team ORDER BY name").all(),
      profile: getProfile(db),
      partners: withPartnerStats(db, list(db, COLLECTIONS.partners), req.user!),
      contacts: shapeContacts(list(db, COLLECTIONS.contacts), req.user!),
      pursuits: config.clientsEnabled ? enrichPursuitsWithClient(db, pursuitsBase, req.user!) : pursuitsBase,
      responses: listResponses(db, req.user!),
      followups: listFollowups(db, req.user!),
      assignees,
      // Names for owners who can no longer be picked, such as a deactivated account. Key absent when there are none.
      ...(pastOwners.length ? { pastOwners } : {}),
      stages: { all: st.all, open: st.open, closed: st.closed, responded: st.responded },
      financial: { contractTypes: CONTRACT_TYPES, placeholderTypes: PLACEHOLDER_TYPES },
      agreements: { reminderDays: reminderDays(db) },
      contracts: contractsFor(db, req.user!, listContracts(db)),
      savedSearches: listSavedSearches(db, req.user!.id),
      ai: { enabled, model, canUse },
      clientsEnabled: config.clientsEnabled,
      ...(config.clientsEnabled ? { clients: listVisibleClientsMinimal(db, req.user!) } : {}),
      // Keep key absent when false so iqsig (clients off) bootstrap stays byte-identical.
      ...(config.clientsEnabled && config.clientFilesEnabled ? { clientFilesEnabled: true } : {}),
      ...(config.clientsEnabled && config.financialsByClientEnabled ? { financialsByClient: true } : {}),
      ...(config.aiAssistantEnabled ? { aiAssistant: true } : {}),
      // Key absent when false so the flag-off bootstrap stays byte-identical.
      ...(config.roadmapFlowEnabled ? { roadmapFlow: true } : {}),
      // Key absent when false so the flag-off bootstrap (and its contacts) stays byte-identical.
      ...(config.linkedinImportEnabled ? { linkedinImport: true } : {}),
      // Key absent when false so every bootstrap without company knowledge stays byte-identical.
      ...(config.companyProfileEnabled ? { companyProfile: true } : {}),
      setAsidesEnabled: config.setAsidesEnabled,
      sampleNotices: config.sampleNotices,
      // FOR-28 G3: demo / fictional-data wording in the UI shows only in demo mode. Key absent when false.
      ...(config.demoMode ? { demoMode: true } : {}),
      // Brand layer extras (keys the active layer adds; a layer without a bootstrap hook adds none, so its bootstrap is unchanged).
      ...(brandLayerFor(config)?.bootstrap?.(config) ?? {})
    };
  });

  // Silo first (a contact tied to a client `user` cannot see is dropped, so GET :id below turns that into 404),
  // then LinkedIn fields are attached only when the flag is on; with the flag off it returns exactly `rows`.
  const shapeContacts = (rows: any[], user?: SessionUser | null) => {
    const siloed = config.clientsEnabled ? enrichContactsWithClient(db, rows, user) : rows;
    return config.linkedinImportEnabled ? enrichContactsWithLinkedin(db, siloed) : siloed;
  };

  for (const c of Object.values(COLLECTIONS)) {
    const base = `/api/${c.name}`;
    const shape = (rows: any[], user?: SessionUser | null) => {
      if (c.name === "pursuits") {
        const baseRows = withAiSuggestions(db, withScores(db, rows));
        return config.clientsEnabled ? enrichPursuitsWithClient(db, baseRows, user) : baseRows;
      }
      if (c.name === "contacts") return shapeContacts(rows, user);
      return c.name === "partners" ? withPartnerStats(db, rows, user) : rows;
    };
    /** A pursuit someone else created is hidden (404) from a role without viewTeam. */
    const shown = (u: SessionUser, rec: { createdBy?: number | null; owner?: string }) => c.name !== "pursuits" || seesPursuit(u, rec);
    // Saving a partner runs its agreement expiry check, so a date inside the reminder window gets its follow-up at once.
    const saved = (id: string, user?: SessionUser | null) => {
      if (c.name === "partners") {
        syncAgreementFollowups(db, { partnerId: id });
        return withPartnerStats(db, [getOne(db, c, id)!], user)[0];
      }
      const rec = getOne(db, c, id);
      if (c.name === "pursuits" && rec) {
        return config.clientsEnabled ? enrichPursuitsWithClient(db, [rec], user)[0] : rec;
      }
      if (c.name === "contacts" && rec && (config.clientsEnabled || config.linkedinImportEnabled)) return shapeContacts([rec], user)[0];
      return rec;
    };

    app.get(base, { preHandler: requireUser }, async req => shape(list(db, c).filter(r => shown(req.user!, r)), req.user!));

    app.get(`${base}/:id`, { preHandler: requireUser }, async (req, reply) => {
      const rec = getOne(db, c, (req.params as any).id);
      if (!rec || !shown(req.user!, rec)) return reply.code(404).send({ error: "Not found." });
      const shaped = shape([rec], req.user!);
      if (!shaped.length) return reply.code(404).send({ error: "Not found." });
      return shaped[0];
    });

    app.post(base, { preHandler: requireUser }, async (req, reply) => {
      if (!can.create(req.user!)) return deny(reply, "Your role cannot add records.");
      const input = withoutServerFields(c, req.body);
      const { values, errors } = cleanInput(c, input, false, db);
      if (Object.keys(errors).length) return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: errors });
      let clientIdToSet: number | null = null;
      if ((c.name === "pursuits" || c.name === "contacts") && config.clientsEnabled && req.body && typeof req.body === "object") {
        const rb = req.body as Record<string, unknown>;
        if ("client_id" in rb || "clientId" in rb) {
          const rawCid = "client_id" in rb ? rb.client_id : rb.clientId;
          const checked = (c.name === "contacts" ? validateContactClientId : validatePursuitClientId)(db, req.user!, rawCid === undefined ? null : rawCid);
          if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });
          clientIdToSet = checked.clientId;
        }
      }
      // LinkedIn fields: not part of COLLECTIONS.contacts, so cleanInput above already ignored them. Only looked at,
      // validated and written when the flag is on; off, they are stripped exactly like an unknown field would be.
      let linkedinUrlToSet: string | null = null, connectedOnToSet: string | null = null;
      if (c.name === "contacts" && config.linkedinImportEnabled && req.body && typeof req.body === "object") {
        const rb = req.body as Record<string, unknown>;
        if ("linkedinUrl" in rb || "linkedin_url" in rb) {
          const checked = checkContactLinkedinUrl("linkedinUrl" in rb ? rb.linkedinUrl : rb.linkedin_url);
          if (!checked.ok) return reply.code(400).send({ error: checked.error, fields: { linkedinUrl: checked.error } });
          linkedinUrlToSet = checked.value;
        }
        if ("connectedOn" in rb || "connected_on" in rb) {
          const checked = checkContactConnectedOn("connectedOn" in rb ? rb.connectedOn : rb.connected_on);
          if (!checked.ok) return reply.code(400).send({ error: checked.error, fields: { connectedOn: checked.error } });
          connectedOnToSet = checked.value;
        }
      }
      if (c.name === "pursuits") stampNewPursuit(values, today());
      const id = db.transaction(() => {
        const newId = insert(db, c, values, { createdBy: req.user!.id, history: c.name === "contacts" ? undefined : [{ d: today(), by: req.user!.name, text: "Created." }] });
        if (c.name === "pursuits" && config.clientsEnabled && clientIdToSet !== null) {
          db.prepare("UPDATE pursuits SET client_id = ? WHERE id = ?").run(clientIdToSet, newId);
        }
        if (c.name === "contacts" && config.clientsEnabled && clientIdToSet !== null) {
          db.prepare("UPDATE contacts SET client_id = ? WHERE id = ?").run(clientIdToSet, newId);
        }
        if (linkedinUrlToSet !== null || connectedOnToSet !== null) {
          if (linkedinUrlToSet !== null) db.prepare("UPDATE contacts SET linkedin_url = ? WHERE id = ?").run(linkedinUrlToSet, newId);
          if (connectedOnToSet !== null) db.prepare("UPDATE contacts SET connected_on = ? WHERE id = ?").run(connectedOnToSet, newId);
        }
        logActivity(db, actorOf(req), "create", c.entity, newId, `Created ${c.entity} "${c.label(values)}"`, values);
        if (c.name === "pursuits") logAiAssist(db, actorOf(req), (req.body as any)?.aiFillId, newId, values);
        if (c.name === "contacts" && config.clientsEnabled && clientIdToSet !== null) {
          logActivity(db, actorOf(req), "edit", "contact", newId, `Assigned contact "${c.label(values)}" to client #${clientIdToSet}`, { client_id: { from: null, to: clientIdToSet } });
        }
        return newId;
      })();
      return reply.code(201).send(saved(id, req.user!));
    });

    app.put(`${base}/:id`, { preHandler: requireUser }, async (req, reply) => {
      const id = (req.params as any).id;
      // Capability & ownership check first so Viewer gets 403 and Member gets 404 for not-owned before any field check.
      if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit records.");
      const existing = getOne(db, c, id);
      if (!existing || !can.edit(req.user!, existing)) return reply.code(404).send({ error: "Not found." });
      // Silo: a contact tied to a client the caller cannot see 404s here, same as a missing record.
      if (c.name === "contacts" && config.clientsEnabled && !enrichContactsWithClient(db, [existing], req.user!).length) {
        return reply.code(404).send({ error: "Not found." });
      }
      let clientUpdate: { set: boolean; clientId: number | null } = { set: false, clientId: null };
      if ((c.name === "pursuits" || c.name === "contacts") && config.clientsEnabled && req.body && typeof req.body === "object") {
        const rb = req.body as Record<string, unknown>;
        if ("client_id" in rb || "clientId" in rb) {
          const rawCid = "client_id" in rb ? rb.client_id : rb.clientId;
          const checked = (c.name === "contacts" ? validateContactClientId : validatePursuitClientId)(db, req.user!, rawCid === undefined ? null : rawCid);
          if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });
          clientUpdate = { set: true, clientId: checked.clientId };
        }
      }
      let linkedinUrlToSet: string | null = null, connectedOnToSet: string | null = null;
      if (c.name === "contacts" && config.linkedinImportEnabled && req.body && typeof req.body === "object") {
        const rb = req.body as Record<string, unknown>;
        if ("linkedinUrl" in rb || "linkedin_url" in rb) {
          const checked = checkContactLinkedinUrl("linkedinUrl" in rb ? rb.linkedinUrl : rb.linkedin_url);
          if (!checked.ok) return reply.code(400).send({ error: checked.error, fields: { linkedinUrl: checked.error } });
          linkedinUrlToSet = checked.value;
        }
        if ("connectedOn" in rb || "connected_on" in rb) {
          const checked = checkContactConnectedOn("connectedOn" in rb ? rb.connectedOn : rb.connected_on);
          if (!checked.ok) return reply.code(400).send({ error: checked.error, fields: { connectedOn: checked.error } });
          connectedOnToSet = checked.value;
        }
      }
      const res = applyRecordEdit(db, c, req.user!, actorOf(req), id, req.body, today());
      if (res.status === 403) return deny(reply, res.error);
      if (res.status === 404) return reply.code(404).send({ error: res.error });
      if (res.status === 400) return reply.code(400).send({ error: res.error, fields: res.fields });
      if (linkedinUrlToSet !== null || connectedOnToSet !== null) {
        db.transaction(() => {
          if (linkedinUrlToSet !== null) db.prepare("UPDATE contacts SET linkedin_url = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(linkedinUrlToSet, id);
          if (connectedOnToSet !== null) db.prepare("UPDATE contacts SET connected_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(connectedOnToSet, id);
        })();
      }
      if (clientUpdate.set) {
        const prevRow = db.prepare(`SELECT client_id FROM ${c.name} WHERE id = ?`).get(id) as { client_id: number | null } | undefined;
        const prevCid = prevRow?.client_id ?? null;
        if (prevCid !== clientUpdate.clientId) {
          db.transaction(() => {
            if (c.name === "pursuits") {
              db.prepare("UPDATE pursuits SET client_id = ?, client_stage_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(clientUpdate.clientId, id);
              if (prevCid !== null) db.prepare("DELETE FROM board_positions WHERE scope = ? AND pursuit_id = ?").run(`client:${prevCid}`, id);
              logActivity(db, actorOf(req), "edit", "pursuit", id, `Updated client for pursuit "${res.merged.title}"`, { client_id: { from: prevCid, to: clientUpdate.clientId } });
            } else {
              db.prepare("UPDATE contacts SET client_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(clientUpdate.clientId, id);
              logActivity(
                db, actorOf(req), "edit", "contact", id,
                clientUpdate.clientId ? `Assigned contact "${res.merged.name}" to client #${clientUpdate.clientId}` : `Unassigned contact "${res.merged.name}" from client`,
                { client_id: { from: prevCid, to: clientUpdate.clientId } }
              );
            }
          })();
        }
      }
      if (!res.changed && !clientUpdate.set && linkedinUrlToSet === null && connectedOnToSet === null) return c.name === "partners" ? shape([res.before], req.user!)[0] : saved(id, req.user!);
      return saved(id, req.user!);
    });

    app.delete(`${base}/:id`, { preHandler: requireUser }, async (req, reply) => {
      const id = (req.params as any).id;
      if (!can.delete(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot delete records.");
      const before = getOne(db, c, id);
      if (!before || !can.delete(req.user!, before) || !shown(req.user!, before)) return reply.code(404).send({ error: "Not found." });
      if (c.name === "contacts" && config.clientsEnabled && !enrichContactsWithClient(db, [before], req.user!).length) {
        return reply.code(404).send({ error: "Not found." });
      }
      db.transaction(() => { deleteRecordLogged(db, c, actorOf(req), before); })();
      return { ok: true };
    });
  }

  registerFeatureRoutes(app, db, { requireUser, deny, actorOf });
  registerPartnerRoutes(app, db, { requireUser, deny, actorOf });
  registerAdminRoutes(app, db, { requireUser, deny, actorOf, hashPassword, randomToken, config, stepUpDenied });
  registerBackupRoutes(app, db, { requireUser, deny, actorOf, stepUpDenied }, config.appName, config.clientsEnabled && config.clientFilesEnabled);
  registerCustomFieldRoutes(app, db, { requireUser, deny, actorOf });
  registerSavedSearchRoutes(app, db, { requireUser, deny, actorOf });
  registerDashboardRoutes(app, db, { requireUser, deny });
  registerPipelineHistoryRoutes(app, db, { requireUser, deny });
  const aiRuntime = registerAiRoutes(app, db, { requireUser, deny, actorOf }, ai, { assistantEnabled: config.aiAssistantEnabled });
  registerAiScoreRoute(app, db, { requireUser, deny, actorOf }, ai, aiRuntime);
  registerAiImportRoute(app, db, { requireUser, deny, actorOf }, ai, aiRuntime, config.setAsidesEnabled);
  registerAiAssistantRoute(app, db, { requireUser, deny, actorOf }, ai, aiRuntime, config.aiAssistantEnabled, {
    clientsEnabled: config.clientsEnabled, aiTimeZone: config.aiTimeZone
  });
  registerCompanyProfileRoutes(app, db, { requireUser, deny, actorOf }, config.companyProfileEnabled);
  registerSearchRoutes(app, db, { requireUser, deny }, { clientsEnabled: config.clientsEnabled, clientFilesEnabled: config.clientFilesEnabled });
  registerContractRoutes(app, db, { requireUser, deny, actorOf });
  registerIntegrationRoutes(app, db, { requireUser, deny, actorOf }, { sam, govwin });
  registerFinancialsRoutes(app, db, { requireUser, deny, actorOf }, config.clientsEnabled && config.financialsByClientEnabled);
  registerRoadmapRoutes(app, db, { requireUser, deny, actorOf });
  registerProposalRoutes(app, db, { requireUser, deny, actorOf });
  registerClientRoutes(app, db, { requireUser, deny, actorOf }, config.clientsEnabled);
  registerAiReportOrganizeRoute(app, db, { requireUser, deny, actorOf }, ai, aiRuntime, config.clientsEnabled);
  registerClientFileRoutes(app, db, { requireUser, deny, actorOf }, config.clientsEnabled && config.clientFilesEnabled);
  authFlow.register(app);

  app.get("/api/whats-new", { preHandler: requireUser }, async () => ({ items: brandWhatsNew(loadWhatsNew(undefined, { demo: config.demoMode }), config.appName) }));

  // ---------- export ----------
  app.get("/api/export/:kind", { preHandler: requireUser }, async (req, reply) => {
    if (!can.export(req.user!)) return deny(reply, "Your role cannot export.");
    const kind = String((req.params as any).kind).replace(/\.csv$/, "") as Collection["name"];
    const c = COLLECTIONS[kind];
    if (!c) return reply.code(404).send({ error: "Unknown export." });
    const archived = (req.query as any)?.archived === "1";
    if (archived && !can.manageSchema(req.user!)) return deny(reply, "Only Admins can export archived custom fields.");
    // Contacts tied to a client the caller cannot see are left out (silo); columns stay exactly as today.
    const exported = kind === "pursuits" ? list(db, c).filter(p => seesPursuit(req.user!, p)) : [];
    const baseRows = kind === "pursuits" ? (config.clientsEnabled ? enrichPursuitsWithClient(db, exported, req.user!) : exported)
      : kind === "contacts" && config.clientsEnabled ? siloContacts(db, list(db, c), req.user!) : list(db, c);
    const extra = exportColumns(db, kind, baseRows, archived);
    // An owner that is an account is written by name, which an import reads back. Team list ids stay as they are.
    const names = ownerNames(db), ownerCell = (id: string) => (/^\d+$/.test(id) ? names.get(id) ?? id : id);
    const rows = kind === "pursuits" ? extra.rows.map((r: any) => ({ ...r, owner: ownerCell(String(r.owner || "")), forecastDate: r.forecast?.date ?? "" })) : extra.rows;
    // Set-aside column omitted entirely when SET_ASIDES_ENABLED is off; the field stays on the record and the API unchanged.
    const omitSetAside = kind === "pursuits" && !config.setAsidesEnabled;
    const keys = ["id", ...c.fields.map(f => f.key).filter(k => !omitSetAside || k !== "setAside"), ...(kind === "pursuits" ? ["targetDollars", "weightedValue", "forecastDate"] : [])];
    const clientHdr = kind === "pursuits" && config.clientsEnabled ? ["Client"] : [];
    const clientKey = kind === "pursuits" && config.clientsEnabled ? ["client_name"] : [];
    logActivity(db, actorOf(req), "export", kind, "", `Exported ${rows.length} ${kind} to CSV${archived ? " (with archived custom fields)" : ""}`, { count: rows.length, ...(archived ? { includeArchived: true } : {}) });
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="phasewick-${kind}-${today()}.csv"`);
    return toCsv([...keys, ...extra.headers, ...clientHdr], rows, [...keys, ...extra.keys, ...clientKey]);
  });

  // ---------- import ----------
  const importKind = (k: unknown): ImportKind | null => (k === "partners" || k === "contacts" || k === "pursuits" ? k : null);
  const importSource = (body: any) => (typeof body?.xlsxBase64 === "string" && body.xlsxBase64.trim() ? { xlsxBase64: body.xlsxBase64 } : body?.csv);

  app.get("/api/import/targets", { preHandler: requireUser }, async (req, reply) => {
    const qKind = (req.query as any)?.kind;
    if (!can.import(req.user!) && !(qKind === "pursuits" && can.importPursuits(req.user!))) return deny(reply, "Your role cannot import.");
    return {
      ...(can.import(req.user!) ? { partners: importTargets(db, "partners"), contacts: importTargets(db, "contacts") } : {}),
      ...(can.import(req.user!) && config.linkedinImportEnabled ? { linkedin: LINKEDIN_TARGETS } : {}),
      ...(can.importPursuits(req.user!) ? { pursuits: importTargets(db, "pursuits", config.setAsidesEnabled) } : {})
    };
  });

  app.post("/api/import/preview", { preHandler: requireUser }, async (req, reply) => {
    const body = (req.body || {}) as any;
    // LinkedIn connections is its own code path (src/linkedin.ts): a different preamble/header, not a COLLECTIONS
    // kind. Gated first so an unknown or off-flag "linkedin" kind falls straight through to the same "Choose
    // partners, contacts or pursuits." error every other unknown kind gets - no special-cased 404/500 when off.
    if (body.kind === "linkedin" && config.linkedinImportEnabled) {
      if (!can.import(req.user!)) return deny(reply, "Your role cannot import.");
      const preview = buildLinkedinPreview(db, importSource(body), body.mapping);
      if (preview.error) return reply.code(400).send(preview);
      return preview;
    }
    const kind = importKind(body.kind);
    if (kind === "pursuits") {
      if (!can.importPursuits(req.user!)) return deny(reply, "Your role cannot import opportunities.");
    } else {
      if (!can.import(req.user!)) return deny(reply, "Your role cannot import.");
    }
    if (!kind) return reply.code(400).send({ error: "Choose partners, contacts or pursuits." });
    const preview = buildPreview(db, kind, importSource(body), body.mapping, { valueMap: body.valueMap, setAsidesEnabled: config.setAsidesEnabled });
    if (preview.error) return reply.code(400).send(preview);
    return preview;
  });

  app.post("/api/import/commit", { preHandler: requireUser }, async (req, reply) => {
    const body = (req.body || {}) as any;
    if (body.kind === "linkedin" && config.linkedinImportEnabled) {
      if (!can.import(req.user!)) return deny(reply, "Your role cannot import.");
      const result = commitLinkedinImport(db, actorOf(req), importSource(body), body.mapping, body.filename);
      if ("error" in result) return reply.code(400).send(result);
      return reply.code(201).send(result);
    }
    const kind = importKind(body.kind);
    if (kind === "pursuits") {
      if (!can.importPursuits(req.user!)) return deny(reply, "Your role cannot import opportunities.");
    } else {
      if (!can.import(req.user!)) return deny(reply, "Your role cannot import.");
    }
    if (!kind) return reply.code(400).send({ error: "Choose partners, contacts or pursuits." });
    const result = commitImport(db, actorOf(req), kind, importSource(body), body.mapping, body.filename, { valueMap: body.valueMap, setAsidesEnabled: config.setAsidesEnabled });
    if ("error" in result) return reply.code(400).send(result);
    return reply.code(201).send(result);
  });

  app.get("/api/import/batches", { preHandler: requireUser }, async (req, reply) => {
    if (!can.import(req.user!) && !can.importPursuits(req.user!)) return deny(reply, "Your role cannot import.");
    // Members see only their own imports. Roles that can undo anyone's import see every batch, but who ran or undid
    // someone else's is the account owner's to see, as in the activity log.
    const own = !can.viewActivity(req.user!), me = req.user!.id, all = seesAllActivity(req.user!);
    const rows = listImportBatches(db, own ? me : undefined);
    // Without viewTeam, someone else's pursuit import stays hidden along with its pursuits.
    return rows.filter(b => b.kind !== "pursuits" || seesPursuit(req.user!, { createdBy: b.created_by })).map(b => ({
      ...b, canUndo: !b.undone_at && (b.kind === "pursuits" ? can.importPursuits(req.user!) : can.undoImport(req.user!, b)),
      ...(all ? {} : {
        created_by: b.created_by === me ? me : null, created_by_email: b.created_by === me ? b.created_by_email : null,
        undone_by: b.undone_by === me ? me : null, undone_by_email: b.undone_by === me ? b.undone_by_email : null
      })
    }));
  });

  app.post("/api/import/batches/:id/undo", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    const found = findImportBatch(db, id);
    const batch = found?.batch;
    if (!batch) {
      if (!can.undoImport(req.user!, { created_by: req.user!.id }) && !can.importPursuits(req.user!)) return deny(reply, "Only Admins, Editors, or the person who ran this import can undo it.");
      return reply.code(404).send({ error: "Import not found." });
    }
    if (batch.kind === "pursuits") {
      if (!can.importPursuits(req.user!)) return deny(reply, "Your role cannot undo opportunity imports.");
      if (!seesPursuit(req.user!, { createdBy: batch.created_by })) return reply.code(404).send({ error: "Import not found." });
    } else if (!can.undoImport(req.user!, batch)) {
      return deny(reply, "Only Admins, Editors, or the person who ran this import can undo it.");
    }
    const result = undoImport(db, actorOf(req), id);
    if ("error" in result) return reply.code(result.status || 400).send({ error: result.error });
    return result;
  });

  // ---------- activity log ----------
  app.get("/api/activity", { preHandler: requireUser }, async (req, reply) => {
    if (!can.viewActivity(req.user!)) return deny(reply, "Your role cannot view the activity log.");
    const q = req.query as any;
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
    // The scope comes from the session only; filters below can narrow it, never widen it.
    const scope = activityScope(req.user!);
    const where: string[] = [scope.sql], args: unknown[] = [...scope.args];
    if (q.action) { where.push("action = ?"); args.push(String(q.action)); }
    if (q.before) { where.push("id < ?"); args.push(Number(q.before)); }
    if (q.entity !== undefined) {
      if (!/^[a-z_]{1,20}$/.test(String(q.entity))) return reply.code(400).send({ error: "Unknown activity entity." });
      where.push("entity = ?"); args.push(String(q.entity));
    }
    if (q.entityId !== undefined) {
      if (!/^[\w-]{1,64}$/.test(String(q.entityId))) return reply.code(400).send({ error: "Invalid record id." });
      where.push("entity_id = ?"); args.push(String(q.entityId));
    }
    const rows = db.prepare(`SELECT * FROM activity_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args, limit) as any[];
    return rows.map(r => ({ ...r, changes: JSON.parse(r.changes || "{}") }));
  });

  // ---------- users (Admin) ----------
  const publicUser = (u: any) => ({ id: u.id, email: u.email, name: u.name, role: u.role, active: !!u.active, isOwner: u.is_owner === 1, lockedUntil: u.locked_until && u.locked_until > Date.now() ? u.locked_until : null, createdAt: u.created_at, ...securityColumns(u) });

  app.get("/api/users", { preHandler: requireUser }, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage users.");
    return (db.prepare("SELECT * FROM users ORDER BY name").all() as any[]).map(publicUser);
  });

  app.post("/api/users", { preHandler: requireUser }, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage users.");
    const b = (req.body || {}) as any;
    if (sendsOwnerFlag(b)) return reply.code(400).send({ error: OWNER_FLAG_MSG });
    const email = String(b.email || "").trim().toLowerCase(), name = String(b.name || "").trim(), role = String(b.role || "") as Role;
    const fields: Record<string, string> = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) fields.email = "Enter a valid email.";
    if (!name || name.length > 120) fields.name = "Name is required.";
    if (!ROLES.includes(role)) fields.role = "Choose a role.";
    const pw = passwordProblem(b.password);
    if (pw) fields.password = pw;
    if (!fields.email && db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) fields.email = "A user with this email already exists.";
    if (Object.keys(fields).length) return reply.code(400).send({ error: "Please fix the highlighted fields.", fields });
    // A new account that can reach the sensitive actions would be a way around the check, so it needs the check too.
    const ask = isSensitiveRole(db, role) ? stepUpDenied(req, reply) : null;
    if (ask) return ask;
    const hash = await hashPassword(b.password);
    const info = db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").run(email, name, role, hash);
    logActivity(db, actorOf(req), "user_create", "user", String(info.lastInsertRowid), `Created user ${email} as ${role}`, { email, name, role });
    // Locked QA accounts keep their starting password and never get a welcome email.
    const qa = isQaAccount(config, email);
    // The welcome email promises a forced password change, so welcomeEmailEnabled implies this even if
    // forcePasswordChangeOnCreate itself is off. Neither flag affects any other user-creation behavior.
    if (!qa && (config.forcePasswordChangeOnCreate || config.welcomeEmailEnabled)) {
      db.prepare("UPDATE users SET must_change_password = 1 WHERE id = ?").run(info.lastInsertRowid);
    }
    const welcomeEmail = !qa && config.welcomeEmailEnabled
      ? await sendWelcomeEmail(welcome, config, { name, email }, b.password)
      : undefined;
    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(info.lastInsertRowid);
    return reply.code(201).send(welcomeEmail ? { ...publicUser(row), welcomeEmail } : publicUser(row));
  });

  app.patch("/api/users/:id", { preHandler: requireUser }, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage users.");
    const id = Number((req.params as any).id);
    const u = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as any;
    if (!u) return reply.code(404).send({ error: "User not found." });
    const b = (req.body || {}) as any;
    if (sendsOwnerFlag(b)) return reply.code(400).send({ error: OWNER_FLAG_MSG });
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (b.role !== undefined) {
      if (!ROLES.includes(b.role)) return reply.code(400).send({ error: "Choose a valid role." });
      if (b.role !== "Admin" && isLastActiveAdmin(db, u)) return reply.code(400).send({ error: "There must be at least one active Admin." });
      if (demotesOwner(u, b.role)) return reply.code(400).send({ error: OWNER_DEMOTE_MSG });
      if (b.role !== u.role) changes.role = { from: u.role, to: b.role };
    }
    if (b.active !== undefined) {
      if (typeof b.active !== "boolean") return reply.code(400).send({ error: "Active must be true or false." });
      if (!b.active && isQaAccount(config, u.email)) return reply.code(400).send({ error: QA_DEACTIVATE_MSG });
      if (!b.active && isLastActiveAdmin(db, u)) return reply.code(400).send({ error: "There must be at least one active Admin." });
      if (!b.active && u.is_owner) return reply.code(400).send({ error: OWNER_DEACTIVATE_MSG });
      if (id === req.user!.id && !b.active) return reply.code(400).send({ error: "You cannot deactivate your own account." });
      if (!!b.active !== !!u.active) changes.active = { from: !!u.active, to: !!b.active };
    }
    const unlock = b.unlock === true && u.locked_until;
    if (unlock) {
      if (isProtectedOwnerTarget(u, req.user!)) return reply.code(400).send({ error: OWNER_MUTATE_MSG });
      changes.locked = { from: true, to: false };
    }
    if (!Object.keys(changes).length) return publicUser(u);
    const ask = changes.role ? stepUpDenied(req, reply) : null;
    if (ask) return ask;
    db.transaction(() => {
      if (changes.role) db.prepare("UPDATE users SET role = ? WHERE id = ?").run(b.role, id);
      if (changes.active) {
        db.prepare("UPDATE users SET active = ? WHERE id = ?").run(b.active ? 1 : 0, id);
        if (!b.active) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
      }
      if (unlock) db.prepare("UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "user_edit", "user", String(id), `Updated user ${u.email}: ${Object.keys(changes).join(", ")}`, changes);
    })();
    return publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id));
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "Not found." });
    return reply.code(404).type("text/html").send(`<!doctype html><meta charset="utf-8"><title>Not found</title><link rel="icon" href="${brand.faviconSvg}" type="image/svg+xml"><link rel="stylesheet" href="/styles.css"><main class="auth-page"><div class="auth-card"><h1>Page not found</h1><p class="muted">That page does not exist.</p><p><a class="btn" href="/">Go to the CRM</a></p></div></main>`);
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    req.log.error(err);
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    reply.code(status).send({ error: status === 500 ? "Something went wrong on the server. Try again." : err.message });
  });

  return app;
}
