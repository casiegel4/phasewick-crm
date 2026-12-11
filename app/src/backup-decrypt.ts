// Turns an encrypted scheduled backup back into a SQLite file:
//   BACKUP_KEY=... npm run backup:decrypt -- /backups/phasewick-backup-20261210T120000Z.sqlite.gz.enc restored.sqlite
// The key comes only from the environment and is never printed. The output file is created with owner-only access.
import fs from "node:fs";
import { parseKey } from "./secret-box.js";
import { decryptBackup } from "./scheduled-backup.js";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("Usage: BACKUP_KEY=... npm run backup:decrypt -- <backup.sqlite.gz.enc> <output.sqlite>");
  process.exit(2);
}
let key: Buffer | null = null;
try { key = parseKey(process.env.BACKUP_KEY); } catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(2); }
if (!key) { console.error("Set BACKUP_KEY to the key the backup was made with."); process.exit(2); }
if (fs.existsSync(output)) { console.error(`${output} already exists. Choose a new file name.`); process.exit(2); }
try {
  fs.writeFileSync(output, decryptBackup(fs.readFileSync(input), key), { mode: 0o600, flag: "wx" });
  console.log(`Wrote ${output}. Stop the app, keep a copy of the current database, then replace DB_FILE with this file.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
