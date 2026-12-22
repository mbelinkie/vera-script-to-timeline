// Shared by the service, `npm run history:size` and scripts/stt-qa-ops.mjs. The backup tool runs in plain
// Node, so this file imports nothing.

/** Append-only tables: everything that grows because every saved edit is kept (#540). Builds and presenter recording
 * analyses are not edits; they show only in the size of the whole database. */
export const HISTORY_TABLES = [
  "stt_document_revisions", "stt_live_updates", "stt_live_materializations", "stt_live_clients",
  "stt_idea_revisions", "stt_ideas_mutation_receipts", "stt_comment_events", "stt_settings_revisions",
  "stt_project_title_mutations", "stt_document_checkpoints", "stt_checkpoint_approvals",
  "stt_document_restores", "stt_subtitle_copy_revisions",
] as const;

const GB = 1e9;
const DAY_MS = 86_400_000;
/** Chosen from the measurements recorded for #540, linked from the README. */
export const LARGE_HISTORY_BYTES = 10 * GB;
export const LOW_DISK_BYTES = 20 * GB;
export const DISK_FULL_SOON_DAYS = 60;

/** Decimal units, as macOS shows them. */
export function plainSize(bytes: number): string {
  for (const [unit, name] of [[1e12, "TB"], [GB, "GB"], [1e6, "MB"]] as const) {
    if (bytes >= unit * 0.9995) return `${(bytes / unit).toFixed(bytes / unit < 9.95 ? 1 : 0)} ${name}`;
  }
  return bytes > 0 ? "less than 1 MB" : "nothing yet";
}

export interface HistorySpace {
  readonly historyBytes: number;
  /** Absent when free space could not be read. */
  readonly freeBytes?: number;
  /** Absent when growth was not measured. */
  readonly growth?: { readonly bytes: number; readonly ms: number };
}

/** Bytes per day, treating anything younger than a day as one day's work. */
export function dailyGrowth({ growth }: HistorySpace): number {
  return growth ? growth.bytes / Math.max(1, growth.ms / DAY_MS) : 0;
}

/** Whole days until the disk is full at the recent pace; absent when unknown or not growing. */
export function daysUntilFull(space: HistorySpace): number | undefined {
  const daily = dailyGrowth(space);
  return space.freeBytes === undefined || daily <= 0 ? undefined : Math.floor(space.freeBytes / daily);
}

/** Why someone should look at this now, in plain words. Empty when all is well. */
export function historyWarnings(space: HistorySpace): string[] {
  const warnings: string[] = [];
  if (space.historyBytes >= LARGE_HISTORY_BYTES) {
    warnings.push(`Saved history has grown large: ${plainSize(space.historyBytes)}.`);
  }
  if (space.freeBytes !== undefined && space.freeBytes < LOW_DISK_BYTES) {
    warnings.push(`This computer is low on disk space: ${plainSize(space.freeBytes)} free.`);
  }
  const days = daysUntilFull(space);
  if (days !== undefined && days < DISK_FULL_SOON_DAYS) {
    warnings.push(`At the pace of the last week, the disk fills up in about ${days} ${days === 1 ? "day" : "days"}.`);
  }
  return warnings;
}
