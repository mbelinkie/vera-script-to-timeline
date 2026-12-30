import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { TimelineManifestV2, OccurrenceMediaResolutionV2, ScriptDocumentV2 } from "@vera/contracts/v2";

const repository = fileURLToPath(new URL("../../../", import.meta.url));

/** Exactly one of a ready package, an evidenced failed download, or the real Research cutter. */
export type PrepAcquire = { folder: string } | { failed: true } |
  { researchOrigin: string; catalogOrigin: string; exportRoot: string };

export type PreparedBuild = { acquired: number[]; error: string; handoffs: number } | {
  acquired: number[]; error?: never; prepared: string; scriptUntouched: boolean; document: ScriptDocumentV2;
  resolutions: OccurrenceMediaResolutionV2[];
  events: TimelineManifestV2["events"]; sources: TimelineManifestV2["sources"];
  timeline: TimelineManifestV2["timeline"];
};

/** Ordinary Prep Media and compile over a saved script; see research-range-prep.py. */
export function prepareForBuild(request: {
  root: string; document: ScriptDocumentV2; wordMs: number; acquire: PrepAcquire;
}, researchBearer?: string): Promise<PreparedBuild> {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONPATH: join(repository, "python") };
  delete env.VERA_RESEARCH_BEARER;
  if (researchBearer) env.VERA_RESEARCH_BEARER = researchBearer;
  return runPython<PreparedBuild>("./research-range-prep.py", request, env);
}

/** Generated videos with a flash and click every eight frames, and the 18 ranges of #1962. */
export interface SyncSources {
  clickFrames: number[]; sources: Record<string, string>;
  cases: Array<{ rate: string; startMs: number; endMs: number; early: boolean }>;
}
export const makeSyncSources = (root: string) =>
  runPython<SyncSources>("./research-range-sync.py", { action: "sources", root });

/** Package a prepared build and compare every clip in it with Research's own cut. */
export const checkDeliveredSync = (request: { prepared: string; root: string; clickFrames: number[];
  clips: Array<{ rowId: string; cut: string; rate: string; startMs: number; early: boolean }> }) =>
  runPython<{ early: number; clips: number; clicksCompared: number; fewestClicks: number }>(
    "./research-range-sync.py", { action: "check", ...request });

function runPython<T>(script: string, request: object, env: NodeJS.ProcessEnv = {
  ...process.env, PYTHONPATH: join(repository, "python") }): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python"),
      [fileURLToPath(new URL(script, import.meta.url))],
      { cwd: repository, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve(JSON.parse(stdout) as T);
      else reject(new Error(script + " failed: " + stderr.slice(-2000)));
    });
    child.stdin.end(JSON.stringify(request));
  });
}
