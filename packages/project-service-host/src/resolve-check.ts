import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type { PrincipalRef } from "@vera/contracts";
import { readPrivateFile } from "./qa-identity.js";

export type ResolveAttempt = { checkedAt: string } & (
  { outcome: "checked"; edition: "studio" | "free"; version: string } |
  { outcome: "not_running" | "not_found" | "no_connection" | "busy" });
export type ResolveCheckReceipt = ResolveAttempt & { projectId: string; computer: string };
export interface ResolveCheckPort {
  /** Compare the authenticated principal, never a browser-supplied builder ID. */
  permits(projectId: string, principal: PrincipalRef): boolean;
  check(projectId: string, principal: PrincipalRef, signal?: AbortSignal): Promise<ResolveCheckReceipt>;
}
export class ResolveCheckUnavailable extends Error {
  override readonly name = "ResolveCheckUnavailable";
  constructor() { super("Resolve checker unavailable"); }
}
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const MAX_BYTES = 4096;
const TIMEOUT = 10_000;
interface Binding { projectId: string; principalId: string }
interface NativeCommand {
  python: string; cwd: string; args: readonly string[]; timeout: number;
  maxBuffer: number; env: NodeJS.ProcessEnv; signal?: AbortSignal;
}
type Runner = (command: NativeCommand) => Promise<string>;
export const runNative: Runner = command => new Promise((done, fail) => {
  if (command.signal?.aborted) { fail(new ResolveCheckUnavailable()); return; }
  const child = spawn(command.python, [...command.args], { cwd: command.cwd, env: command.env,
    shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let refused = false, stdoutBytes = 0, stderrBytes = 0;
  const chunks: Buffer[] = [];
  const refuse = () => { refused = true; child.kill("SIGKILL"); };
  const timer = setTimeout(refuse, command.timeout);
  command.signal?.addEventListener("abort", refuse, { once: true });
  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBytes += chunk.length;
    if (stdoutBytes > command.maxBuffer) refuse();
    else chunks.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.length;
    if (stderrBytes > command.maxBuffer) refuse();
  });
  child.on("error", () => { refused = true; });
  // Hold the in-process owner until the child has exited AND closed its pipes.
  // Never kill Resolve or another owner; only this status-only child.
  child.once("close", code => {
    clearTimeout(timer);
    command.signal?.removeEventListener("abort", refuse);
    if (refused || code !== 0) fail(new ResolveCheckUnavailable());
    else done(Buffer.concat(chunks).toString("utf8"));
  });
});

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ResolveCheckUnavailable();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}
export function parseResolveAttempt(stdout: string, started: number, ended: number): ResolveAttempt {
  if (Buffer.byteLength(stdout) > MAX_BYTES) throw new ResolveCheckUnavailable();
  const result = record(JSON.parse(stdout) as unknown);
  const { outcome, checkedAt, edition, version } = result;
  if (typeof checkedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(checkedAt)) throw new ResolveCheckUnavailable();
  const stamp = Date.parse(checkedAt);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString() !== checkedAt || stamp < started || stamp > ended) throw new ResolveCheckUnavailable();
  if (outcome === "checked" && keys(result, ["outcome", "checkedAt", "edition", "version"]) &&
      (edition === "studio" || edition === "free") && typeof version === "string" && /^\d{1,6}(?:\.\d{1,6}){3}$/u.test(version)) {
    return { outcome, checkedAt, edition, version };
  }
  if ((outcome === "not_running" || outcome === "not_found" || outcome === "no_connection" || outcome === "busy") &&
      keys(result, ["outcome", "checkedAt"])) return { outcome, checkedAt };
  throw new ResolveCheckUnavailable();
}

export function createLocalResolveCheck(binding: Binding, cwd: string, options: {
  runner?: Runner; computer?: string; now?: () => number;
} = {}): ResolveCheckPort {
  const { projectId, principalId } = binding;
  const computer = options.computer ?? hostname();
  if (!UUID.test(projectId) || !UUID.test(principalId) || !isAbsolute(cwd) ||
      !computer.trim() || computer.length > 255 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(computer)) throw new ResolveCheckUnavailable();
  const permits = (project: string, principal: PrincipalRef) => project === projectId &&
    principal.principalKind === "user" && principal.principalId === principalId;
  // Do not inherit agent credentials, PYTHONPATH, owner FDs or arbitrary native loaders.
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL"])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  let active = false;
  const now = options.now ?? Date.now;
  return { permits, async check(project, principal, signal) {
    if (!permits(project, principal) || active || signal?.aborted) throw new ResolveCheckUnavailable();
    active = true;
    try {
      const started = now();
      const stdout = await (options.runner ?? runNative)({ python: resolve(cwd, ".venv/bin/python"), cwd,
        args: ["-I", "-m", "vera_timeline_agent.resolve_inventory_cli", "status"],
        timeout: TIMEOUT, maxBuffer: MAX_BYTES, env, ...(signal && { signal }) });
      if (signal?.aborted) throw new ResolveCheckUnavailable();
      return { ...parseResolveAttempt(stdout, started, now()), projectId, computer };
    } catch { throw new ResolveCheckUnavailable(); }
    finally { active = false; }
  } };
}

/** Only the explicit local authoring launcher may opt in, using its private 0600
 * binding outside the repository. Merely listening on loopback is not sufficient. */
export async function localResolveCheckFromEnvironment(env: NodeJS.ProcessEnv, cwd: string,
  protectedRoots: readonly string[], platform = process.platform): Promise<ResolveCheckPort | undefined> {
  const path = env.VERA_STT_LOCAL_RESOLVE_BUILDER_FILE;
  if (path === undefined) return undefined;
  if (platform !== "darwin" || !isAbsolute(path)) throw new ResolveCheckUnavailable();
  const binding = record(JSON.parse(await readPrivateFile(path, protectedRoots)) as unknown);
  if (!keys(binding, ["projectId", "principalId"]) || typeof binding.projectId !== "string" ||
      typeof binding.principalId !== "string") throw new ResolveCheckUnavailable();
  return createLocalResolveCheck({ projectId: binding.projectId, principalId: binding.principalId }, cwd);
}
