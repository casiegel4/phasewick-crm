// Node registry of brand layers (local app, Docker image, app tests). Registers the iqsig layer. The Worker never
// imports this file: its build generates worker/src/generated/brand-layers.ts with the same layer.
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../config.js";
import { registerBrandLayer } from "../brand-layer.js";
import { createIqsigLayer } from "./iqsig/layer.js";

/** Source folder of every brand layer (TypeScript, public/ and fixtures/). The Docker image copies it as is. */
export const BRANDS_DIR = path.join(APP_ROOT, "src", "brands");
export const brandDir = (id: string) => path.join(BRANDS_DIR, id);

const readText = (file: string) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };

registerBrandLayer(createIqsigLayer({
  proposalTemplateBody: readText(path.join(brandDir("iqsig"), "fixtures", "proposal-template.txt")),
  publicDir: path.join(brandDir("iqsig"), "public")
}));
