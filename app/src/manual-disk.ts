// Node-only: load guide sources from the brand layers' manual folders (worker/src/brands/<layer>/manual/) for the
// local app and tests. The Worker embeds the same files at build time (scripts/build-assets.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractManualBody, rewriteManualImgSrc, type EmbeddedManual, type ManualBrand } from "./manual.js";

const APP_SRC = path.dirname(fileURLToPath(import.meta.url));

/** Brand layer folder that holds each manual (the Phasewick guide lives in the iqsig layer). */
const MANUAL_LAYER: Record<ManualBrand, string> = { phasewick: "iqsig" };

/** Read guide.html + referenced images from worker/src/brands/<layer>/manual/ (or `manualRoot`/{brand}/ when given). */
export function readManualFromDisk(brand: ManualBrand, manualRoot?: string): EmbeddedManual {
  const dir = manualRoot
    ? path.join(manualRoot, brand)
    : path.join(APP_SRC, "..", "..", "worker", "src", "brands", MANUAL_LAYER[brand], "manual");
  const html = fs.readFileSync(path.join(dir, "guide.html"), "utf8");
  const bodyHtml = rewriteManualImgSrc(extractManualBody(html));
  const names = [...new Set([...bodyHtml.matchAll(/\/manual\/assets\/([^"']+)/g)].map(m => m[1]))];
  const images: EmbeddedManual["images"] = {};
  for (const name of names) {
    const file = path.join(dir, "assets", name);
    const buf = fs.readFileSync(file);
    const ext = path.extname(name).toLowerCase();
    const type = ext === ".svg" ? "image/svg+xml" : "image/png";
    images[name] = { type, b64: buf.toString("base64") };
  }
  return { brand, bodyHtml, images };
}