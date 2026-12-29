import { describe, expect, it } from "vitest";
import { createLocalResolveCheck, localResolveCheckFromEnvironment, parseResolveAttempt, runNative } from "../src/resolve-check.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const principalId = "22222222-2222-4222-8222-222222222222";
const principal = { principalKind: "user" as const, principalId };
const binding = { projectId, principalId };
const checkedAt = "2026-12-28T10:00:00.000Z";
const stamp = Date.parse(checkedAt);
const receipt = { checkedAt, outcome: "checked", edition: "studio", version: "21.2.1.7" };
const options = { computer: "test-mac", now: () => stamp };

describe("trusted local Resolve checker", () => {
  it("uses only fixed arguments and validates the fresh native answer", async () => {
    const port = createLocalResolveCheck(binding, "/trusted", { ...options, runner: command => {
      expect(command).toMatchObject({ python: "/trusted/.venv/bin/python", cwd: "/trusted",
        args: ["-I", "-m", "vera_timeline_agent.resolve_inventory_cli", "status"], timeout: 10000, maxBuffer: 4096 });
      expect(Object.keys(command.env).every(key => ["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL"].includes(key))).toBe(true);
      return Promise.resolve(JSON.stringify(receipt));
    } });
    expect(await port.check(projectId, principal)).toEqual({ ...receipt, projectId, computer: "test-mac" });
  });
  it.each(["not_running", "not_found", "busy", "no_connection"])("preserves %s without inventing a version", async outcome => {
    const port = createLocalResolveCheck(binding, "/trusted", { ...options, runner: () => Promise.resolve(JSON.stringify({ outcome, checkedAt })) });
    expect(await port.check(projectId, principal)).toEqual({ outcome, checkedAt, projectId, computer: "test-mac" });
  });
  it("refuses wrong project, wrong principal and service before starting", async () => {
    let calls = 0;
    const port = createLocalResolveCheck(binding, "/trusted", { ...options, runner: () => { calls++; return Promise.resolve(JSON.stringify(receipt)); } });
    await expect(port.check(principalId, principal)).rejects.toThrow("unavailable");
    await expect(port.check(projectId, { ...principal, principalId: projectId })).rejects.toThrow("unavailable");
    await expect(port.check(projectId, { ...principal, principalKind: "service" })).rejects.toThrow("unavailable");
    expect(calls).toBe(0);
  });
  it("keeps ownership through cancellation and refuses overlapping calls", async () => {
    let finish!: (text: string) => void;
    const port = createLocalResolveCheck(binding, "/trusted", { ...options, runner: () => new Promise(done => { finish = done; }) });
    const abort = new AbortController();
    const first = port.check(projectId, principal, abort.signal);
    abort.abort();
    await expect(port.check(projectId, principal)).rejects.toThrow("unavailable");
    finish(JSON.stringify(receipt));
    await expect(first).rejects.toThrow("unavailable");
    const retry = port.check(projectId, principal);
    finish(JSON.stringify(receipt));
    await expect(retry).resolves.toMatchObject({ outcome: "checked" });
  });
  it("terminates an overdue child and refuses its output", async () => {
    await expect(runNative({ python: process.execPath, cwd: process.cwd(),
      args: ["-e", "setInterval(() => {}, 1000)"], timeout: 50, maxBuffer: 4096, env: {} }))
      .rejects.toThrow("unavailable");
  });
  it("bounds real process output and rejects a failed exit", async () => {
    const command = { python: process.execPath, cwd: process.cwd(), timeout: 2000, maxBuffer: 4096, env: {} };
    await expect(runNative({ ...command, args: ["-e", "process.stdout.write('x'.repeat(8192))"] })).rejects.toThrow("unavailable");
    await expect(runNative({ ...command, args: ["-e", "process.exit(2)"] })).rejects.toThrow("unavailable");
    await expect(runNative({ ...command, args: ["-e", "process.stdout.write('ok')"] })).resolves.toBe("ok");
  });
  it("does not expose process errors or pretend timeout means closed", async () => {
    const port = createLocalResolveCheck(binding, "/trusted", { ...options, runner: () => Promise.reject(new Error("private timeout detail")) });
    await expect(port.check(projectId, principal)).rejects.toThrow(/^Resolve checker unavailable$/u);
  });
  it.each(["bad JSON", "x".repeat(4097), JSON.stringify({ ...receipt, version: "bad" }),
    JSON.stringify({ ...receipt, checkedAt: "2026-12-27T10:00:00.000Z" }),
    JSON.stringify({ ...receipt, computer: "forged" }), JSON.stringify({ ...receipt, outcome: "not_running" }),
    JSON.stringify({ checkedAt, outcome: "unknown" })])("rejects malformed or stale receipt", async stdout => {
    const port = createLocalResolveCheck(binding, "/trusted", { ...options, runner: () => Promise.resolve(stdout) });
    await expect(port.check(projectId, principal)).rejects.toThrow("unavailable");
  });
  it("does not enable an unconfigured or non-Mac host", async () => {
    await expect(localResolveCheckFromEnvironment({}, "/trusted", [], "darwin")).resolves.toBeUndefined();
    await expect(localResolveCheckFromEnvironment({ VERA_STT_LOCAL_RESOLVE_BUILDER_FILE: "/private/builder" }, "/trusted", [], "linux")).rejects.toThrow("unavailable");
    expect(() => parseResolveAttempt(JSON.stringify(receipt), stamp + 1, stamp + 2)).toThrow();
  });
});
