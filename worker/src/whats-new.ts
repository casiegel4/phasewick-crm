/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Worker version of app/src/whats-new.ts: reads the copy of fixtures/whats-new.json embedded at build time.
import { WHATS_NEW_JSON } from "./generated/fixtures.js";

export interface WhatsNewItem { date: string; text: string }

/** Invalid entries are skipped, and demoOnly entries unless opts.demo; output is newest first. `json` is the file's text (defaults to the embedded fixture). */
export function loadWhatsNew(json: string = WHATS_NEW_JSON, opts: { demo?: boolean } = {}): WhatsNewItem[] {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.items) ? (raw as any).items : [];
  return list
    .filter((x: any) => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date)) && typeof x.text === "string" && x.text.trim())
    // FOR-28 G3: notes marked "demoOnly" (demo / fictional-data wording) are shown only in demo mode (DEMO_MODE=1).
    .filter((x: any) => !x.demoOnly || opts.demo === true)
    .map((x: any) => ({ date: String(x.date), text: x.text.trim().slice(0, 300) }))
    .slice(0, 50)
    .sort((a: WhatsNewItem, b: WhatsNewItem) => b.date.localeCompare(a.date));
}
