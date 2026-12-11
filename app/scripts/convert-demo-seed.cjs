// One-off: converts demo/data.js into fixtures/seed.json. Dates become "@<dayOffset>", "@<hourOffset>h" or "@<dayOffset>THH:MM" tokens.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "../../demo/data.js"), "utf8");
const ctx = { window: {} };
vm.runInNewContext(src, ctx);
const d = n => "@" + n;
const h = n => "@" + n + "h";
const seed = ctx.window.IQ_SEED(d, h);
const out = { note: "Fictional sample data only. Converted from demo/data.js.", team: seed.team, profile: seed.profile,
  partners: seed.partners, contacts: seed.contacts, pursuits: seed.pursuits, followups: seed.followups, responses: seed.responses };
fs.writeFileSync(path.join(__dirname, "../fixtures/seed.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`partners=${out.partners.length} contacts=${out.contacts.length} pursuits=${out.pursuits.length} followups=${out.followups.length} responses=${out.responses.length}`);
