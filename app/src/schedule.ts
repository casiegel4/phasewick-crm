// The Node app's scheduled jobs, all started here. The Worker runs the same jobs from its one cron trigger (CrmDO.runScheduled).
import type { DB } from "./db.js";
import { startAgreementTimer } from "./partners.js";
import { startPipelineSnapshots } from "./pipeline-history.js";
import { startSamSchedule, type SamDeps } from "./sam.js";
import { startBackupSchedule, type BackupSchedule } from "./scheduled-backup.js";

/**
 * Agreement expiry follow-ups and the day's pipeline totals (at start, then every 6 hours), daily SAM.gov pull (with key) and encrypted database backups (when BACKUP_DIR is set). Returns a stop function.
 */
export function startScheduledJobs(
  db: DB,
  sam: SamDeps,
  log: (msg: string) => void,
  backups?: { schedule: BackupSchedule; logError: (msg: string) => void }
) {
  const agreements = startAgreementTimer(db, log);
  const snapshots = startPipelineSnapshots(db, log);
  const stopSam = startSamSchedule(db, sam, log);
  const stopBackups = backups ? startBackupSchedule(db, backups.schedule, log, backups.logError) : () => {};
  return () => { clearInterval(agreements); clearInterval(snapshots); stopSam(); stopBackups(); };
}
