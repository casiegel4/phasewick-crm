// Single sign-on with OpenID Connect (authorization code flow with PKCE), configured only by environment variables so the
// same build runs on any host. Works with Microsoft Entra ID, Okta, Google Workspace, Keycloak and any standard OIDC provider.
// Shared by the Node app and the Worker; network calls go through an injected fetch so tests never reach the network.
import crypto, { webcrypto } from "node:crypto";
import { ROLES, type Role } from "./records.js";
import { parseKey } from "./secret-box.js";

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Exact redirect URI registered with the provider: PUBLIC_URL + /api/auth/sso/callback unless OIDC_REDIRECT_URI is set. */
  redirectUri: string;
  scopes: string;
  /** Button text on the sign-in page, for example "Microsoft". */
  label: string;
  /** Lower-case email domains allowed to sign in with SSO. Empty means any domain the provider vouches for. */
  allowedDomains: string[];
  /** Create a CRM user on first SSO sign-in (just-in-time provisioning). Off: an Admin must add the user first. */
  jit: boolean;
  /** Role for users created by JIT provisioning when no role mapping applies. */
  defaultRole: Role;
  /** Claim holding the email address. Entra ID often needs preferred_username. */
  emailClaim: string;
  /** Optional claim with group or app-role names (for example roles or groups), mapped through roleMap. */
  roleClaim: string;
  /** Provider value to CRM role, from OIDC_ROLE_MAP="CRM-Admins=Admin,CRM-Editors=Editor". The highest mapped role wins. */
  roleMap: Record<string, Role>;
  tokenAuth: "client_secret_post" | "client_secret_basic";
  /** OIDC_REQUIRE_MFA_CLAIM=1: refuse sign-ins whose ID token does not list "mfa" in amr (Entra ID and Okta send it). */
  requireMfaClaim: boolean;
}

export interface AuthConfig {
  /** AES-256-GCM key for MFA secrets at rest (MFA_ENCRYPTION_KEY). Null stores them unencrypted, for fictional data only. */
  mfaKey: Buffer | null;
  /** SSO_REQUIRED=1: password sign-in is refused for everyone except Admins, who must also use MFA (break-glass access). */
  ssoRequired: boolean;
  oidc: OidcConfig | null;
  /** Why SSO is off although some OIDC_* variables are set, for the Admin security page and the log. */
  oidcProblem: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const flag = (v: unknown) => ["1", "true", "yes", "on"].includes(str(v).toLowerCase());

/** Reads the auth settings from process.env or Worker vars. Throws only for a malformed MFA_ENCRYPTION_KEY. */
export function loadAuthConfig(env: Record<string, unknown>, publicUrl = ""): AuthConfig {
  const e = (k: string) => str(env[k]);
  const base: AuthConfig = { mfaKey: parseKey(env.MFA_ENCRYPTION_KEY), ssoRequired: flag(env.SSO_REQUIRED), oidc: null, oidcProblem: "" };
  const issuer = e("OIDC_ISSUER").replace(/\/+$/, ""), clientId = e("OIDC_CLIENT_ID"), clientSecret = e("OIDC_CLIENT_SECRET");
  if (!issuer && !clientId && !clientSecret) return base;
  const redirectUri = e("OIDC_REDIRECT_URI") || (publicUrl ? `${publicUrl}/api/auth/sso/callback` : "");
  const missing = [!issuer && "OIDC_ISSUER", !clientId && "OIDC_CLIENT_ID", !clientSecret && "OIDC_CLIENT_SECRET", !redirectUri && "OIDC_REDIRECT_URI or PUBLIC_URL"].filter(Boolean);
  if (missing.length) return { ...base, oidcProblem: `Missing ${missing.join(", ")}.` };
  if (!/^https:\/\//.test(issuer) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(issuer)) return { ...base, oidcProblem: "OIDC_ISSUER must be an https:// URL." };
  const defaultRole = (e("OIDC_DEFAULT_ROLE") || "Viewer") as Role;
  if (!ROLES.includes(defaultRole)) return { ...base, oidcProblem: `OIDC_DEFAULT_ROLE must be one of ${ROLES.join(", ")}.` };
  const roleMap: Record<string, Role> = {};
  for (const pair of e("OIDC_ROLE_MAP").split(",").map(s => s.trim()).filter(Boolean)) {
    const i = pair.lastIndexOf("=");
    const k = pair.slice(0, i).trim(), r = pair.slice(i + 1).trim() as Role;
    if (i <= 0 || !ROLES.includes(r)) return { ...base, oidcProblem: `OIDC_ROLE_MAP entry "${pair.slice(0, 60)}" must look like GroupName=Role.` };
    roleMap[k] = r;
  }
  return {
    ...base,
    oidc: {
      issuer, clientId, clientSecret, redirectUri,
      scopes: e("OIDC_SCOPES") || "openid email profile",
      label: (e("OIDC_PROVIDER_NAME") || "SSO").slice(0, 40),
      allowedDomains: e("OIDC_ALLOWED_DOMAINS").toLowerCase().split(/[\s,]+/).filter(Boolean),
      jit: flag(env.OIDC_JIT_PROVISIONING),
      defaultRole,
      emailClaim: e("OIDC_EMAIL_CLAIM") || "email",
      roleClaim: e("OIDC_ROLE_CLAIM"),
      roleMap,
      tokenAuth: e("OIDC_TOKEN_AUTH") === "client_secret_basic" ? "client_secret_basic" : "client_secret_post",
      requireMfaClaim: flag(env.OIDC_REQUIRE_MFA_CLAIM)
    }
  };
}

// ---------- provider metadata and keys ----------
interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
type Jwk = webcrypto.JsonWebKey & { kid?: string; alg?: string; use?: string };
type Fetch = typeof fetch;

const CACHE_MS = 60 * 60 * 1000;
const b64url = (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url");
const subtle = (): webcrypto.SubtleCrypto => ((globalThis as any).crypto?.subtle as webcrypto.SubtleCrypto) || webcrypto.subtle;

export class OidcError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

async function getJson(fetchFn: Fetch, url: string, init?: RequestInit): Promise<any> {
  let res: Response;
  try { res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(10000), redirect: "manual" }); }
  catch { throw new OidcError("provider_unreachable", `Could not reach the sign-in provider at ${new URL(url).host}.`); }
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (!res.ok || !body || typeof body !== "object") throw new OidcError("provider_error", `The sign-in provider answered ${res.status}${body?.error ? ` (${String(body.error).slice(0, 60)})` : ""}.`);
  return body;
}

export function createOidcClient(cfg: OidcConfig, fetchFn: Fetch, now: () => number = Date.now) {
  let disco: { at: number; v: Discovery } | null = null;
  let keys: { at: number; v: Jwk[] } | null = null;

  async function discovery(): Promise<Discovery> {
    if (disco && now() - disco.at < CACHE_MS) return disco.v;
    const d = await getJson(fetchFn, `${cfg.issuer}/.well-known/openid-configuration`);
    if (String(d.issuer || "").replace(/\/+$/, "") !== cfg.issuer) throw new OidcError("issuer_mismatch", "The provider's issuer does not match OIDC_ISSUER.");
    for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) if (typeof d[k] !== "string" || !/^https?:\/\//.test(d[k])) throw new OidcError("provider_error", `The provider metadata has no ${k}.`);
    disco = { at: now(), v: d as Discovery };
    return disco.v;
  }

  async function jwks(force = false): Promise<Jwk[]> {
    if (!force && keys && now() - keys.at < CACHE_MS) return keys.v;
    const d = await discovery();
    const body = await getJson(fetchFn, d.jwks_uri);
    if (!Array.isArray(body.keys)) throw new OidcError("provider_error", "The provider's key set is not valid.");
    keys = { at: now(), v: body.keys };
    return keys.v;
  }

  /** Builds the provider URL and the values the callback must check. Nothing is stored here. */
  async function authorizationUrl(): Promise<{ url: string; state: string; nonce: string; verifier: string }> {
    const d = await discovery();
    const state = b64url(crypto.randomBytes(32)), nonce = b64url(crypto.randomBytes(32)), verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const u = new URL(d.authorization_endpoint);
    const p = { response_type: "code", client_id: cfg.clientId, redirect_uri: cfg.redirectUri, scope: cfg.scopes, state, nonce, code_challenge: challenge, code_challenge_method: "S256" };
    for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
    return { url: u.toString(), state, nonce, verifier };
  }

  async function verifyIdToken(token: string, nonce: string): Promise<Record<string, unknown>> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new OidcError("bad_token", "The provider's ID token is malformed.");
    let header: any, claims: any;
    try { header = JSON.parse(Buffer.from(parts[0], "base64url").toString()); claims = JSON.parse(Buffer.from(parts[1], "base64url").toString()); }
    catch { throw new OidcError("bad_token", "The provider's ID token is malformed."); }
    const alg = String(header.alg || "");
    const algo = alg === "RS256" ? { imp: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, ver: { name: "RSASSA-PKCS1-v1_5" }, kty: "RSA" }
      : alg === "PS256" ? { imp: { name: "RSA-PSS", hash: "SHA-256" }, ver: { name: "RSA-PSS", saltLength: 32 }, kty: "RSA" }
      : alg === "ES256" ? { imp: { name: "ECDSA", namedCurve: "P-256" }, ver: { name: "ECDSA", hash: "SHA-256" }, kty: "EC" } : null;
    // "none" and HMAC algorithms are refused: only the provider's published public keys can sign a token we accept.
    if (!algo) throw new OidcError("bad_token", `The ID token uses an algorithm this app does not accept (${alg.slice(0, 10) || "none"}).`);
    const pick = (list: Jwk[]) => list.find(k => k.kty === algo.kty && (!header.kid || k.kid === header.kid) && (!k.use || k.use === "sig") && (!k.alg || k.alg === alg));
    let jwk = pick(await jwks());
    if (!jwk) jwk = pick(await jwks(true));
    if (!jwk) throw new OidcError("bad_token", "The ID token was signed with a key the provider does not publish.");
    const { kid: _k, alg: _a, use: _u, key_ops: _o, ...material } = jwk as any;
    const key = await subtle().importKey("jwk", material, algo.imp as any, false, ["verify"]);
    const ok = await subtle().verify(algo.ver as any, key, Buffer.from(parts[2], "base64url"), Buffer.from(`${parts[0]}.${parts[1]}`));
    if (!ok) throw new OidcError("bad_token", "The ID token signature is not valid.");
    const t = Math.floor(now() / 1000), skew = 120;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (String(claims.iss || "").replace(/\/+$/, "") !== cfg.issuer) throw new OidcError("bad_token", "The ID token is from another issuer.");
    if (!aud.includes(cfg.clientId)) throw new OidcError("bad_token", "The ID token is for another application.");
    if (aud.length > 1 && claims.azp !== undefined && claims.azp !== cfg.clientId) throw new OidcError("bad_token", "The ID token is for another application.");
    if (typeof claims.exp !== "number" || claims.exp < t - skew) throw new OidcError("bad_token", "The ID token has expired.");
    if (typeof claims.iat === "number" && claims.iat > t + skew) throw new OidcError("bad_token", "The ID token is dated in the future.");
    if (typeof claims.nbf === "number" && claims.nbf > t + skew) throw new OidcError("bad_token", "The ID token is not valid yet.");
    if (typeof claims.nonce !== "string" || claims.nonce.length !== nonce.length || !crypto.timingSafeEqual(Buffer.from(claims.nonce), Buffer.from(nonce))) throw new OidcError("bad_token", "The ID token does not match this sign-in.");
    if (typeof claims.sub !== "string" || !claims.sub) throw new OidcError("bad_token", "The ID token has no subject.");
    return claims;
  }

  /** Exchanges the code and returns the verified ID token claims. */
  async function finish(code: string, verifier: string, nonce: string): Promise<Record<string, unknown>> {
    const d = await discovery();
    const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: verifier });
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    if (cfg.tokenAuth === "client_secret_basic") headers.authorization = "Basic " + Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64");
    else { form.set("client_id", cfg.clientId); form.set("client_secret", cfg.clientSecret); }
    const tok = await getJson(fetchFn, d.token_endpoint, { method: "POST", headers, body: form.toString() });
    if (typeof tok.id_token !== "string") throw new OidcError("bad_token", "The provider did not return an ID token. Check that the openid scope is allowed.");
    return verifyIdToken(tok.id_token, nonce);
  }

  return { discovery, authorizationUrl, finish, verifyIdToken };
}
export type OidcClient = ReturnType<typeof createOidcClient>;

/** The identity the CRM uses from verified claims, or an error code the sign-in page explains. */
export function identityFrom(cfg: OidcConfig, claims: Record<string, unknown>): { sub: string; email: string; name: string; role: Role | null } | { error: string } {
  const email = String(claims[cfg.emailClaim] ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) return { error: "no_email" };
  if (claims.email_verified === false || claims.email_verified === "false") return { error: "email_unverified" };
  const domain = email.split("@")[1];
  if (cfg.allowedDomains.length && !cfg.allowedDomains.includes(domain)) return { error: "domain" };
  const name = String(claims.name ?? [claims.given_name, claims.family_name].filter(Boolean).join(" ") ?? "").trim().slice(0, 120) || email.split("@")[0];
  let role: Role | null = null;
  if (cfg.roleClaim) {
    const raw = claims[cfg.roleClaim];
    const values = (Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]).map(String);
    // ROLES runs from most to least access, so the first match is the highest role the provider grants.
    role = ROLES.find(r => values.some(v => cfg.roleMap[v] === r)) ?? null;
  }
  return { sub: String(claims.sub), email, name, role };
}
