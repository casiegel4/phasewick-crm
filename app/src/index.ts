import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { buildApp } from "./app.js";
import { autoSeed } from "./seed.js";
import { loadSamConfig, type SamDeps } from "./sam.js";
import { loadAiConfig, type AiDeps } from "./ai.js";
import { applyOwnerEmail } from "./owner.js";
import { startScheduledJobs } from "./schedule.js";
import { cuiProblemMessage, cuiProblems } from "./hardening.js";
import { loadBackupSchedule } from "./scheduled-backup.js";
import { readManualFromDisk } from "./manual-disk.js";

const config = loadConfig();
// CUI_MODE: refuse to start until every setting CUI needs is in place, before the database is even opened.
const cuiIssues = cuiProblems(k => process.env[k], config, "node");
if (cuiIssues.length) { console.error(cuiProblemMessage(cuiIssues)); process.exit(1); }
// Encrypted database backups to BACKUP_DIR (off when it is unset). Throws here, before anything starts, when BACKUP_KEY is missing or malformed.
const backups = loadBackupSchedule(process.env);
const db = openDb(config.dbFile);
const sam: SamDeps = { config: loadSamConfig(process.env), apiKey: () => process.env.SAM_GOV_API_KEY, fetch: (...a) => globalThis.fetch(...a) };
const ai: AiDeps = { config: loadAiConfig(process.env), apiKey: () => process.env.ANTHROPIC_API_KEY, fetch: (...a) => globalThis.fetch(...a), secretKeyRaw: process.env.AI_KEY_ENCRYPTION_KEY || process.env.MFA_ENCRYPTION_KEY };
const app = await buildApp(config, db, { sam, ai, loadManual: () => readManualFromDisk("phasewick") });

if (await autoSeed(db, process.env)) app.log.info("Demo data and logins rebuilt (AUTO_SEED).");
applyOwnerEmail(db, process.env.OWNER_EMAIL, msg => app.log.info(msg));

const users = (db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number }).n;
if (!users) app.log.warn("No users yet. Run `SEED_ADMIN_PASSWORD=... npm run seed` to create the first admin.");
startScheduledJobs(db, sam, msg => app.log.info(msg), backups ? { schedule: backups, logError: msg => app.log.error(msg) } : undefined);

const shutdown = async () => { await app.close(); db.close(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
