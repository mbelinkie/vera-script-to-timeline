import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { loadOutbound, type OutboundAttempt } from "./selective-outbound.ts";

/** Update keeps the managed timeline, but build IDs and script revisions change each time. */
export interface OutboundTimeline {
  readonly projectId: string;
  readonly documentId: string;
  readonly resolveProjectId: string;
  readonly timelineId: string;
}

export function outboundMemoryPath(folder: string, timeline: OutboundTimeline): string {
  const { projectId, documentId, resolveProjectId, timelineId } = timeline;
  const key = createHash("sha256").update(JSON.stringify([projectId, documentId, resolveProjectId, timelineId])).digest("hex");
  return join(folder, `${key}.json`);
}

/** Rows left out of a finished update by choice. Blocked rows were never a choice. */
export function skippedRows(attempt: OutboundAttempt): string[] {
  const { plan, completed } = loadOutbound(JSON.stringify(attempt));
  if (!completed) throw new Error("Cannot remember the skips of an unfinished update");
  return plan.changes.filter(({ disposition }) => disposition === "skipped")
    .flatMap(({ change }) => change.edits.map(({ rowId }) => String(rowId)));
}

/** Each finished update replaces the last one's skips, including with none. */
export async function rememberOutboundSkips(path: string, attempt: OutboundAttempt): Promise<void> {
  const rows = skippedRows(attempt);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.next`;
  await writeFile(temporary, JSON.stringify(rows) + "\n", { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
}

export async function lastOutboundSkips(path: string): Promise<string[]> {
  let text: string;
  try { text = await readFile(path, "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows) || !rows.every((row) => typeof row === "string")) throw new Error("Invalid saved skips");
  return rows;
}
