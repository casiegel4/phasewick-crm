import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "./config.js";

export const WHATS_NEW_FILE = path.join(APP_ROOT, "fixtures", "whats-new.json");

export interface WhatsNewItem { date: string; text: string }

/** Read on every request so the file can be edited without a restart. Invalid entries (and demoOnly ones outside demo mode) are skipped; output is newest first. */
export function loadWhatsNew(file = WHATS_NEW_FILE, opts: { demo?: boolean } = {}): WhatsNewItem[] {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; }
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.items) ? (raw as any).items : [];
  return list
    .filter((x: any) => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date)) && typeof x.text === "string" && x.text.trim())
    // FOR-28 G3: notes marked "demoOnly" (demo / fictional-data wording) are shown only in demo mode (DEMO_MODE=1).
    .filter((x: any) => !x.demoOnly || opts.demo === true)
    .map((x: any) => ({ date: String(x.date), text: x.text.trim().slice(0, 300) }))
    .slice(0, 50)
    .sort((a: WhatsNewItem, b: WhatsNewItem) => b.date.localeCompare(a.date));
}
