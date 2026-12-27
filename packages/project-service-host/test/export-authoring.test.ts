import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, symlinkSync, readlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentFor } from "../../project-documents/test/helpers.js";
import { EXPORT_AUTHORING_EXIT, runExportAuthoringCli } from "../src/export-authoring.js";

const projectId = randomUUID();
const document = documentFor(projectId);
const head = { projectId, document, revision: 2 };
const token = "a".repeat(64);
let dir: string;
let env: NodeJS.ProcessEnv;
const spyWrite = (stream: typeof process.stdout | typeof process.stderr) => vi.spyOn(stream, "write").mockImplementation(() => true);
let stdout: ReturnType<typeof spyWrite>;
let stderr: ReturnType<typeof spyWrite>;
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vera-export-test-"));
  env = { VERA_EXPORT_CWD: dir, VERA_STT_QA_AUTHORING_TOKEN: token };
  stdout = spyWrite(process.stdout);
  stderr = spyWrite(process.stderr);
  request.mockReset().mockImplementation(() => Promise.resolve(Response.json(head)));
});

afterEach(() => {
  stdout.mockRestore();
  stderr.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

const run = (args = [projectId, "script.json"], config = env) => runExportAuthoringCli(args, config, request);

it("exports the exact saved document, normalizes the project ID and honors cwd precedence", async () => {
  expect(EXPORT_AUTHORING_EXIT).toEqual({ ok: 0, refused: 1, usage: 64, write: 73 });
  const other = join(dir, "other");
  mkdirSync(other);
  expect(await run([projectId.toUpperCase(), "script.json"], { ...env, INIT_CWD: other })).toBe(0);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe("http://127.0.0.1:38429/v1/projects/" + projectId + "/document");
  expect(init?.method).toBe("GET");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + token);
  expect(new Headers(init?.headers).get("accept")).toBe("application/json");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  expect(init?.signal?.aborted).toBe(false);
  expect(readFileSync(join(dir, "script.json"), "utf8")).toBe(JSON.stringify(document, null, 2) + "\n");
  expect(readdirSync(dir).sort()).toEqual(["other", "script.json"]);
  expect(readdirSync(other)).toEqual([]);
  expect(stderr).not.toHaveBeenCalled();
  expect(stdout).toHaveBeenCalledExactlyOnceWith("Saved project " + projectId + " script to " + join(dir, "script.json") + "\n");
  expect(await run([projectId, "second.json"], {
    INIT_CWD: other, VERA_STT_QA_AUTHORING_TOKEN: token, VERA_STT_QA_PORT: "43210",
  })).toBe(0);
  expect(request.mock.calls[1]?.[0]).toBe("http://127.0.0.1:43210/v1/projects/" + projectId + "/document");
  expect(readFileSync(join(other, "second.json"), "utf8")).toBe(JSON.stringify(document, null, 2) + "\n");
  expect(readdirSync(other)).toEqual(["second.json"]);
});

it("rejects usage and invalid configuration without fetching or creating files", async () => {
  for (const args of [[], [projectId], ["not-a-uuid", "script.json"], [projectId, ""], [projectId, "script.json", "extra"]]) {
    expect(await run(args)).toBe(64);
  }
  for (const invalidToken of [undefined, "", "a".repeat(63), "A".repeat(64), "g".repeat(64)]) {
    const config = { ...env };
    if (invalidToken === undefined) delete config.VERA_STT_QA_AUTHORING_TOKEN;
    else config.VERA_STT_QA_AUTHORING_TOKEN = invalidToken;
    expect(await run(undefined, config)).toBe(1);
  }
  for (const port of ["80", "1023", "65536", "12.5", "38429/path", " 38429"]) {
    expect(await run(undefined, { ...env, VERA_STT_QA_PORT: port })).toBe(1);
  }
  expect(request).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  expect(readdirSync(dir)).toEqual([]);
});

it("refuses missing project, transport errors, malformed and foreign documents with no partial file", async () => {
  const foreign = randomUUID();
  const responses = [
    new Response("private upstream detail", { status: 404 }),
    new Response("private upstream detail", { status: 403 }),
    new Response("not JSON"),
    Response.json(null),
    Response.json({ ...head, projectId: foreign }),
    Response.json({ ...head, document: { ...document, projectId: foreign } }),
    Response.json({ projectId }),
    Response.json({ ...head, document: { ...document, schemaVersion: "invalid" } }),
  ];
  for (const response of responses) {
    request.mockResolvedValueOnce(response);
    expect(await run()).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  }
  for (const error of [new Error("private upstream detail"), new DOMException("private upstream detail", "TimeoutError")]) {
    request.mockRejectedValueOnce(error);
    expect(await run()).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  }
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr.mock.calls.flat().join(" ")).not.toContain("private upstream detail");
  expect(stderr.mock.calls.flat().join(" ")).not.toContain(token);
  expect(stderr.mock.calls.flat().join(" ")).toContain("HTTP 404");
  expect(stderr.mock.calls.flat().join(" ")).toContain("VALIDATION_ERROR");
});

it("never overwrites existing files or symlinks and cleans staging on write refusal", async () => {
  const path = join(dir, "script.json");
  const target = join(dir, "target.json");
  writeFileSync(path, "original bytes");
  writeFileSync(target, "target bytes");
  symlinkSync(target, join(dir, "link.json"));
  expect(await run()).toBe(73);
  expect(await run([projectId, "link.json"])).toBe(73);
  expect(await run([projectId, "missing/script.json"])).toBe(73);
  expect(readFileSync(path, "utf8")).toBe("original bytes");
  expect(readFileSync(target, "utf8")).toBe("target bytes");
  expect(readlinkSync(join(dir, "link.json"))).toBe(target);
  expect(readdirSync(dir).sort()).toEqual(["link.json", "script.json", "target.json"]);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr.mock.calls.flat().join(" ")).toContain("WRITE_ERROR");
});
