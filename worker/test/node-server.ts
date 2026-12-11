// Test-only: serves a MiniApp over a real node:http socket, passing the raw request path through unnormalized.
import http from "node:http";
import type { MiniApp } from "../src/mini-fastify.js";

export function serveOverHttp(app: MiniApp): Promise<http.Server> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
    const out = await app.handleRaw({ method: req.method || "GET", url: req.url || "/", headers, body: async () => (chunks.length ? Buffer.concat(chunks).toString("utf8") : null) }, req.socket.remoteAddress || "");
    for (const [k, v] of out.headers) res.setHeader(k, v);
    if (out.setCookies.length) res.setHeader("set-cookie", out.setCookies);
    res.statusCode = out.statusCode;
    res.end(out.body === null ? undefined : out.body);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}
