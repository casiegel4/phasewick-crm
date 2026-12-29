/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Serves app/public from the embedded assets module, in place of @fastify/static.
import { ASSETS } from "./generated/assets.js";
import { staticCacheControl } from "../../app/src/static-cache.js";
import { versionOf } from "./pages.js";
import type { MiniReply, MiniRequest } from "./mini-fastify.js";

const decoded = new Map<string, Uint8Array>();
const bytesOf = (key: string, b64: string) => {
  let b = decoded.get(key);
  if (!b) {
    const bin = atob(b64);
    b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    decoded.set(key, b);
  }
  return b;
};

/** posix.normalize for absolute URL paths: resolves "." and ".." without ever leaving "/". */
export function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/") + (p.endsWith("/") && out.length ? "/" : "");
}

// App HTML pages carry {{APP_NAME}} placeholders, so they are only served through renderPage; plain HTML under /brand/ is fine.
const staticAllowed = (n: string) => !n.endsWith(".html") || n.startsWith("/brand/");

export function sendStatic(req: MiniRequest, reply: MiniReply, forcedPath?: string) {
  let p: string;
  try { p = decodeURIComponent(forcedPath ?? req.url.split("?")[0]); } catch { return reply.callNotFound(); }
  if (p.includes("\0")) return reply.callNotFound();
  const n = normalizePath(p);
  const asset = ASSETS[n];
  if (!asset || !staticAllowed(n)) return reply.callNotFound();
  reply.header("Cache-Control", staticCacheControl(req.url, n, versionOf(n))).header("ETag", asset.etag).header("Content-Type", asset.type);
  if (req.headers["if-none-match"] === asset.etag) return reply.code(304).send();
  return reply.send(asset.b64 !== undefined ? bytesOf(n, asset.b64) : asset.text!);
}
