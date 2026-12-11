/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// A small Fastify-compatible adapter over plain request data / web-standard Request+Response.
// It implements exactly the Fastify 4 + @fastify/cookie subset the CRM uses: routes with :params, a "/*" wildcard,
// onRequest/onSend hooks, preHandler, decorateRequest, not-found and error handlers, JSON/text body parsing with
// Fastify's limits and error messages, cookies, HEAD for GET routes, and an inject() shaped like light-my-request.

export interface CookieOptions {
  path?: string; domain?: string; maxAge?: number; expires?: Date; httpOnly?: boolean; secure?: boolean;
  sameSite?: "strict" | "lax" | "none" | boolean; signed?: boolean;
}

export interface Logger { error(...a: unknown[]): void; warn(...a: unknown[]): void; info(...a: unknown[]): void }

export interface MiniRequest {
  method: string;
  /** Path plus query string, as sent (Fastify's req.url). */
  url: string;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  body: unknown;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  ip: string;
  log: Logger;
  user: any;
  session: any;
  [key: string]: any;
}

type Payload = string | Uint8Array | null;
type Hook = (req: MiniRequest, reply: MiniReply) => Promise<unknown> | unknown;
type OnSendHook = (req: MiniRequest, reply: MiniReply, payload: Payload) => Promise<Payload> | Payload;
type Handler = (req: MiniRequest, reply: MiniReply) => Promise<unknown> | unknown;
interface RouteOpts { preHandler?: Hook | Hook[]; onRequest?: Hook | Hook[]; bodyLimit?: number; rawBody?: boolean }
interface Route { method: string; path: string; segments: string[]; wildcard: boolean; preHandler: Hook[]; onRequest: Hook[]; handler: Handler; bodyLimit?: number; rawBody?: boolean }

export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) { super(message); }
}

// ---------- cookies (same output as @fastify/cookie 9 / cookie 0.7) ----------
export function serializeCookie(name: string, value: string, opt: CookieOptions = {}): string {
  let str = `${name}=${encodeURIComponent(value)}`;
  if (opt.maxAge != null) str += "; Max-Age=" + Math.floor(opt.maxAge);
  if (opt.domain) str += "; Domain=" + opt.domain;
  if (opt.path) str += "; Path=" + opt.path;
  if (opt.expires) str += "; Expires=" + opt.expires.toUTCString();
  if (opt.httpOnly) str += "; HttpOnly";
  if (opt.secure) str += "; Secure";
  if (opt.sameSite) {
    const s = typeof opt.sameSite === "string" ? opt.sameSite.toLowerCase() : opt.sameSite;
    str += s === true || s === "strict" ? "; SameSite=Strict" : s === "lax" ? "; SameSite=Lax" : "; SameSite=None";
  }
  return str;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (!key || key in out) continue;
    let val = part.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    try { out[key] = val.includes("%") ? decodeURIComponent(val) : val; } catch { out[key] = val; }
  }
  return out;
}

// ---------- body parsing (Fastify's default JSON parser uses secure-json-parse) ----------
function parseJson(text: string): unknown {
  return JSON.parse(text, function (key, value) {
    if (key === "__proto__") throw new HttpError(400, "Object contains forbidden prototype property", "FST_ERR_CTP_INVALID_JSON_BODY");
    if (key === "constructor" && value && typeof value === "object" && "prototype" in value) {
      throw new HttpError(400, "Object contains forbidden prototype property", "FST_ERR_CTP_INVALID_JSON_BODY");
    }
    return value;
  });
}

const utf8 = new TextEncoder();
const byteLength = (s: string) => utf8.encode(s).length;

// ---------- reply ----------
export class MiniReply {
  statusCode = 200;
  sent = false;
  payload: Payload = null;
  readonly headers = new Map<string, string>();
  readonly cookies = new Map<string, { name: string; value: string; opts: CookieOptions }>();
  notFound = false;

  code(n: number) { this.statusCode = n; return this; }
  status(n: number) { return this.code(n); }
  header(k: string, v: string | number) { this.headers.set(k.toLowerCase(), String(v)); return this; }
  getHeader(k: string) { return this.headers.get(k.toLowerCase()); }
  hasHeader(k: string) { return this.headers.has(k.toLowerCase()); }
  removeHeader(k: string) { this.headers.delete(k.toLowerCase()); return this; }
  type(t: string) { return this.header("content-type", t); }

  send(payload?: unknown) {
    if (this.sent) return this;
    this.sent = true;
    if (payload === undefined) { this.payload = null; return this; }
    if (typeof payload === "string") {
      if (!this.headers.has("content-type")) this.header("content-type", "text/plain; charset=utf-8");
      this.payload = payload;
    } else if (payload instanceof Uint8Array) {
      if (!this.headers.has("content-type")) this.header("content-type", "application/octet-stream");
      this.payload = payload;
    } else {
      if (!this.headers.has("content-type")) this.header("content-type", "application/json; charset=utf-8");
      this.payload = JSON.stringify(payload);
    }
    return this;
  }

  redirect(a: string | number, b?: string | number) {
    const [code, url] = typeof a === "number" ? [a, String(b)] : [typeof b === "number" ? b : 302, a];
    this.code(code).header("location", url);
    return this.send();
  }

  setCookie(name: string, value: string, opts: CookieOptions = {}) {
    const o = { ...opts };
    this.cookies.set(`${name};${o.domain};${o.path || "/"}`, { name, value, opts: o });
    return this;
  }

  clearCookie(name: string, opts: CookieOptions = {}) {
    return this.setCookie(name, "", { path: "/", ...opts, expires: new Date(1), signed: undefined, maxAge: undefined });
  }

  /** Hands the request to the not-found handler (as @fastify/static does for missing files). */
  callNotFound() { this.notFound = true; return this; }
}

// ---------- the app ----------
export interface RawRequest { method: string; url: string; headers: Record<string, string>; body: (rawBody?: boolean) => Promise<string | Uint8Array | null> }
export interface RawResponse { statusCode: number; headers: [string, string][]; setCookies: string[]; body: Payload }

export interface InjectOptions { method?: string; url: string; payload?: unknown; headers?: Record<string, string>; cookies?: Record<string, string>; remoteAddress?: string }
export interface InjectResponse {
  statusCode: number; headers: Record<string, any>; body: string; rawPayload: Uint8Array; payload: string;
  json(): any; cookies: { name: string; value: string }[];
}

export interface MiniAppOptions { logLevel?: string; bodyLimit?: number }

const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export class MiniApp {
  private routes: Route[] = [];
  private onRequestHooks: Hook[] = [];
  private onSendHooks: OnSendHook[] = [];
  private decorations: Record<string, unknown> = {};
  private notFoundHandler: Handler = (_req, reply) => reply.code(404).send({ message: "Not Found", error: "Not Found", statusCode: 404 });
  private errorHandler: (err: any, req: MiniRequest, reply: MiniReply) => unknown = (err, _req, reply) =>
    reply.code(err?.statusCode >= 400 ? err.statusCode : 500).send({ error: String(err?.message || err) });
  readonly bodyLimit: number;
  readonly log: Logger;

  constructor(opts: MiniAppOptions = {}) {
    this.bodyLimit = opts.bodyLimit ?? 1024 * 1024;
    const silent = !opts.logLevel || opts.logLevel === "silent";
    const noop = () => {};
    this.log = silent ? { error: noop, warn: noop, info: noop }
      : { error: (...a) => console.error(...a.map(errText)), warn: (...a) => console.warn(...a.map(errText)), info: opts.logLevel === "info" || opts.logLevel === "debug" ? (...a) => console.log(...a) : noop };
  }

  // ----- registration -----
  private add(method: string, path: string, a: RouteOpts | Handler, b?: Handler) {
    const opts = typeof a === "function" ? {} : a;
    const handler = (typeof a === "function" ? a : b)!;
    const hooks = (h?: Hook | Hook[]) => h ? (Array.isArray(h) ? h : [h]) : [];
    const pre = hooks(opts.preHandler);
    const onRequest = hooks(opts.onRequest);
    const wildcard = path.endsWith("/*");
    this.routes.push({
      method, path, segments: (wildcard ? path.slice(0, -2) : path).split("/"), wildcard, preHandler: pre, onRequest, handler,
      bodyLimit: typeof opts.bodyLimit === "number" && Number.isFinite(opts.bodyLimit) ? opts.bodyLimit : undefined,
      rawBody: opts.rawBody === true
    });
    return this;
  }
  get(path: string, a: RouteOpts | Handler, b?: Handler) { return this.add("GET", path, a, b); }
  post(path: string, a: RouteOpts | Handler, b?: Handler) { return this.add("POST", path, a, b); }
  put(path: string, a: RouteOpts | Handler, b?: Handler) { return this.add("PUT", path, a, b); }
  patch(path: string, a: RouteOpts | Handler, b?: Handler) { return this.add("PATCH", path, a, b); }
  delete(path: string, a: RouteOpts | Handler, b?: Handler) { return this.add("DELETE", path, a, b); }

  addHook(name: "onRequest", fn: Hook): this;
  addHook(name: "onSend", fn: OnSendHook): this;
  addHook(name: string, fn: any) {
    if (name === "onRequest") this.onRequestHooks.push(fn);
    else if (name === "onSend") this.onSendHooks.push(fn);
    else throw new Error(`mini-fastify: unsupported hook ${name}`);
    return this;
  }
  decorateRequest(name: string, value: unknown) { this.decorations[name] = value; return this; }
  setNotFoundHandler(fn: Handler) { this.notFoundHandler = fn; return this; }
  setErrorHandler(fn: (err: any, req: MiniRequest, reply: MiniReply) => unknown) { this.errorHandler = fn; return this; }
  async ready() { return this; }
  async close() { return this; }

  // ----- routing: static segments beat :params, which beat the "/*" wildcard (as in find-my-way) -----
  private match(method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
    const want = method === "HEAD" ? "GET" : method;
    const segs = pathname.split("/");
    let best: { route: Route; params: Record<string, string>; rank: number } | null = null;
    for (const r of this.routes) {
      if (r.method !== want) continue;
      if (r.wildcard) {
        if (segs.length < r.segments.length || !r.segments.every((s, i) => s === segs[i])) continue;
        const rank = 2;
        if (!best || rank < best.rank) best = { route: r, params: { "*": segs.slice(r.segments.length).join("/") }, rank };
        continue;
      }
      if (r.segments.length !== segs.length) continue;
      const params: Record<string, string> = {};
      let ok = true, hasParam = false;
      for (let i = 0; i < segs.length && ok; i++) {
        const s = r.segments[i];
        if (s.startsWith(":")) {
          if (!segs[i]) { ok = false; break; }
          hasParam = true;
          try { params[s.slice(1)] = decodeURIComponent(segs[i]); } catch { ok = false; }
        } else if (s !== segs[i]) ok = false;
      }
      if (!ok) continue;
      const rank = hasParam ? 1 : 0;
      if (!best || rank < best.rank) best = { route: r, params, rank };
      if (rank === 0) break;
    }
    return best;
  }

  // ----- request pipeline -----
  async handleRaw(raw: RawRequest, ip: string): Promise<RawResponse> {
    const qi = raw.url.indexOf("?");
    const pathname = qi < 0 ? raw.url : raw.url.slice(0, qi);
    const query: Record<string, string | string[]> = {};
    if (qi >= 0) {
      for (const [k, v] of new URLSearchParams(raw.url.slice(qi + 1))) {
        const cur = query[k];
        query[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
      }
    }
    const method = raw.method.toUpperCase();
    const req: MiniRequest = {
      ...structuredCloneDecorations(this.decorations),
      method, url: raw.url, params: {}, query, body: undefined, headers: raw.headers,
      cookies: parseCookies(raw.headers.cookie), ip, log: this.log, user: null, session: null
    };
    const reply = new MiniReply();
    const found = this.match(method, pathname);
    if (found) req.params = found.params;

    try {
      for (const hook of this.onRequestHooks) {
        await hook(req, reply);
        if (reply.sent) break;
      }
      if (!reply.sent && found) {
        for (const hook of found.route.onRequest) {
          await hook(req, reply);
          if (reply.sent) break;
        }
      }
      if (!reply.sent && BODY_METHODS.has(method)) {
        const limit = found?.route.bodyLimit ?? this.bodyLimit;
        req.body = await this.parseBody(raw, limit, found?.route.rawBody === true);
      }
      if (!reply.sent) {
        if (!found) await this.runNotFound(req, reply);
        else {
          for (const pre of found.route.preHandler) {
            await pre(req, reply);
            if (reply.sent) break;
          }
          if (!reply.sent) {
            const result = await found.route.handler(req, reply);
            if (reply.notFound && !reply.sent) await this.runNotFound(req, reply);
            else if (!reply.sent && result !== undefined && result !== reply) reply.send(result);
          }
        }
      }
    } catch (err) {
      await this.runError(err, req, reply);
    }
    if (!reply.sent) reply.send();
    return this.finish(req, reply, method);
  }

  private async runNotFound(req: MiniRequest, reply: MiniReply) {
    reply.notFound = false;
    const result = await this.notFoundHandler(req, reply);
    if (!reply.sent && result !== undefined && result !== reply) reply.send(result);
  }

  private async runError(err: any, req: MiniRequest, reply: MiniReply) {
    Object.assign(reply, { statusCode: 200, sent: false, payload: null, notFound: false });
    reply.removeHeader("content-type").removeHeader("content-length");
    try {
      const result = await this.errorHandler(err, req, reply);
      if (!reply.sent && result !== undefined && result !== reply) reply.send(result);
    } catch (e) {
      this.log.error(e);
      if (!reply.sent) reply.code(500).send({ error: "Something went wrong on the server. Try again." });
    }
  }

  private async parseBody(raw: RawRequest, bodyLimit = this.bodyLimit, allowRaw = false): Promise<unknown> {
    const declared = Number(raw.headers["content-length"]);
    if (Number.isFinite(declared) && declared > bodyLimit) throw new HttpError(413, "Request body is too large", "FST_ERR_CTP_BODY_TOO_LARGE");
    const ctHeader = raw.headers["content-type"];
    const ct = (ctHeader || "").split(";")[0].trim().toLowerCase();
    const wantBinary = ct === "application/octet-stream" && allowRaw;
    const rawBody = await raw.body(wantBinary);
    if (wantBinary) {
      if (rawBody === null) return Buffer.alloc(0);
      const bytes = typeof rawBody === "string" ? utf8.encode(rawBody) : rawBody;
      if (bytes.byteLength > bodyLimit) throw new HttpError(413, "Request body is too large", "FST_ERR_CTP_BODY_TOO_LARGE");
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    const text = rawBody === null ? null : typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
    if (text === null || text === "") {
      if (ctHeader && /^application\/json\b/i.test(ctHeader.trim())) {
        throw new HttpError(400, "Body cannot be empty when content-type is set to 'application/json'", "FST_ERR_CTP_EMPTY_JSON_BODY");
      }
      return undefined;
    }
    if (byteLength(text) > bodyLimit) throw new HttpError(413, "Request body is too large", "FST_ERR_CTP_BODY_TOO_LARGE");
    if (ct === "application/json") {
      try { return parseJson(text); } catch (e: any) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, e?.message || "Invalid JSON", "FST_ERR_CTP_INVALID_JSON_BODY");
      }
    }
    if (ct === "text/plain") return text;
    throw new HttpError(415, `Unsupported Media Type: ${ctHeader ?? "undefined"}`, "FST_ERR_CTP_INVALID_MEDIA_TYPE");
  }

  private async finish(req: MiniRequest, reply: MiniReply, method: string): Promise<RawResponse> {
    let payload = reply.payload;
    for (const hook of this.onSendHooks) {
      try { payload = await hook(req, reply, payload); } catch (e) { this.log.error(e); }
    }
    const status = reply.statusCode;
    const noBody = status === 204 || status === 304 || (status >= 100 && status < 200);
    if (noBody) payload = null;
    const headers: [string, string][] = [...reply.headers];
    if (!noBody && !reply.headers.has("content-length")) {
      headers.push(["content-length", String(payload === null ? 0 : typeof payload === "string" ? byteLength(payload) : payload.length)]);
    }
    const setCookies = [...reply.cookies.values()].map(c => serializeCookie(c.name, c.value, c.opts));
    return { statusCode: status, headers, setCookies, body: method === "HEAD" ? null : payload };
  }

  // ----- web-standard entry point (workerd) -----
  async handle(request: Request, ip = ""): Promise<Response> {
    const u = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => { headers[k] = v; });
    const res = await this.handleRaw({
      method: request.method, url: u.pathname + u.search, headers,
      body: async (rawBody) => (!request.body ? null : rawBody ? new Uint8Array(await request.arrayBuffer()) : await request.text())
    }, ip);
    const h = new Headers();
    for (const [k, v] of res.headers) h.set(k, v);
    for (const c of res.setCookies) h.append("set-cookie", c);
    return new Response(res.body, { status: res.statusCode, headers: h });
  }

  // ----- light-my-request compatible test entry point -----
  async inject(opts: InjectOptions): Promise<InjectResponse> {
    const method = (opts.method || "GET").toUpperCase();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers || {})) headers[k.toLowerCase()] = String(v);
    let body: string | Uint8Array | null = null;
    if (opts.payload !== undefined && method !== "GET" && method !== "HEAD") {
      if (opts.payload instanceof Uint8Array) {
        body = opts.payload;
        if (!headers["content-type"]) headers["content-type"] = "application/octet-stream";
        headers["content-length"] = String(body.byteLength);
      } else if (typeof opts.payload === "string") {
        body = opts.payload;
        headers["content-length"] = String(byteLength(body));
      } else {
        body = JSON.stringify(opts.payload);
        if (!headers["content-type"]) headers["content-type"] = "application/json";
        headers["content-length"] = String(byteLength(body));
      }
    }
    if (opts.cookies) {
      const extra = Object.entries(opts.cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");
      headers.cookie = headers.cookie ? `${headers.cookie}; ${extra}` : extra;
    }
    const url = new URL(opts.url, "http://localhost");
    const res = await this.handleRaw({ method, url: url.pathname + url.search, headers, body: async () => body }, opts.remoteAddress ?? "127.0.0.1");
    const outHeaders: Record<string, any> = {};
    for (const [k, v] of res.headers) outHeaders[k] = v;
    if (res.setCookies.length) outHeaders["set-cookie"] = res.setCookies.length === 1 ? res.setCookies[0] : res.setCookies;
    const raw = res.body === null ? new Uint8Array() : typeof res.body === "string" ? utf8.encode(res.body) : res.body;
    const text = new TextDecoder().decode(raw);
    return {
      statusCode: res.statusCode, headers: outHeaders, body: text, payload: text, rawPayload: raw,
      json: () => JSON.parse(text),
      cookies: res.setCookies.map(c => { const [nv] = c.split(";"); const i = nv.indexOf("="); return { name: nv.slice(0, i), value: decodeURIComponent(nv.slice(i + 1)) }; })
    };
  }
}

const structuredCloneDecorations = (d: Record<string, unknown>) => ({ ...d });
const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : e);

export const createApp = (opts: MiniAppOptions = {}) => new MiniApp(opts);
