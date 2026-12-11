// FOR-27b Run B: the company-profile empty prompt in Settings (client.js). Static check.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../../app/src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

test("company profile empty prompt shows only when empty and editable", () => {
  const js = read("client.js");
  assert.match(js, /ck-empty-prompt/);
  assert.match(js, /Start with Capabilities and Past performance/);
  assert.match(js, /Start with Capabilities and Past performance\. The AI uses this in its answers\./);
  // Prompt is gated on canEdit + every field empty.
  const start = js.indexOf("async companyKnowledge(el)");
  const end = js.indexOf("\n    profile(el)", start);
  assert.ok(start > 0 && end > start);
  const block = js.slice(start, end);
  assert.match(block, /canEdit && COMPANY_KNOWLEDGE_FIELDS\.every/);
  assert.match(block, /emptyPrompt\.hidden/);
});
