// #1534 acceptance. Run in the managed disposable Linux checkout, never the retained branch.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/"), "Use a disposable Linux checkout");
const clean = () => assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(), "");
clean();
const scratch = mkdtempSync(join(tmpdir(), "vera-1534-mutations-"));
const http = "project-service-host/src/http.ts";
const api = "project-documents/src/api.ts";
const outer = "enforces the inclusive script save ceiling on POST";
const nearMiss = "retains the default ceiling for all non-exact";
const inner = "authenticates document saves first and rejects both";
const admission = "keeps unauthenticated and cross-origin save bodies";
const cases = [
  ["outer-declared-overflow", http, "Number(length) > maxBytes", "Number(length) > Number.MAX_SAFE_INTEGER", "http", outer, /HTTP refusal\/response timed out/],
  ["outer-stream-overflow", http, "bytes > maxBytes", "bytes > maxBytes + 1", "http", outer, /expected[\s\S]*413/],
  ["outer-declared-old-cap", http, "Number(length) > maxBytes", "Number(length) > MAX_PROJECT_API_BODY_BYTES", "http", outer, /expected[\s\S]*200/],
  ["outer-stream-old-cap", http, "readBoundedBody(incoming, maxBytes)", "readBoundedBody(incoming, MAX_PROJECT_API_BODY_BYTES)", "http", outer, /expected[\s\S]*200/],
  ["outer-command-path", http, 'target === "/authoring/command"', 'target.startsWith("/authoring/command")', "http", nearMiss, /expected[\s\S]*413/],
  ["outer-put-method", http, 'method === "PUT" &&', 'true &&', "http", nearMiss, /expected[\s\S]*413/],
  ["outer-admission", http, "if (!authorized) maxBytes", "if (false && !authorized) maxBytes", "http", admission, /expected[\s\S]*413/],
  ["outer-concurrent-admission", http, "largeBodies >= maxLargeBodies", "largeBodies > maxLargeBodies", "http", "bounds concurrent enlarged saves", /expected[\s\S]*503/],
  ["local-proof", "project-service-host/src/authoring.ts", 'sameOriginBrowser(request) && matchesProof(request.headers.get("x-vera-session"), browserProof)', "sameOriginBrowser(request)", "http", admission, /expected[\s\S]*413/],
  ["account-csrf", "project-service-host/src/account-session.ts", 'return matches(request.headers.get("x-vera-csrf"), session.csrfToken);', "return Boolean(session);", "account-session", "admits large account saves only", /expected[\s\S]*413/],
  ["inner-declared-overflow", api, "Number(length) > maxBytes", "Number(length) > Number.MAX_SAFE_INTEGER", "api", inner, /expected[\s\S]*400/],
  ["inner-stream-overflow", api, "count > maxBytes", "count > maxBytes + 1", "api", inner, /expected[\s\S]*400/],
  ["inner-old-cap", api, "jsonBody(request, MAX_SCRIPT_SAVE_BODY_BYTES)", "jsonBody(request)", "api", "persists a real long document", /expected[\s\S]*200/],
  ["inner-default-cap", api, "maxBytes = MAX_PROJECT_API_BODY_BYTES", "maxBytes = MAX_SCRIPT_SAVE_BODY_BYTES", "api", "limits actual streamed bytes", /expected[\s\S]*400/],
];
try {
  for (const [name, relative, before, after, suite, pattern, failure] of cases) {
    const file = join(root, "packages", relative);
    const original = readFileSync(file, "utf8");
    assert.equal(original.split(before).length, 2, name + ": unique mutation target");
    const report = join(scratch, name + ".json");
    const workspace = suite === "api" ? "@vera/project-documents" : "@vera/project-service-host";
    const run = () => spawnSync("npm", ["run", "test", "-w", workspace, "--",
      "test/" + suite + ".test.ts", "-t", pattern, "--reporter=json", "--outputFile=" + report],
    { cwd: root, stdio: "inherit" });
    try {
      writeFileSync(file, original.replace(before, after));
      const result = run();
      assert.equal(result.status, 1, name + ": mutant must fail");
      const failed = JSON.parse(readFileSync(report, "utf8")).testResults
        .flatMap(s => s.assertionResults).filter(t => t.status === "failed");
      assert.equal(failed.length, 1, name + ": exactly the targeted test fails");
      assert.ok(failed[0].fullName.includes(pattern));
      assert.ok(failed[0].failureMessages.some(message => failure.test(message)), name + ": intended guard assertion");
      console.log("Detected #1534 mutation:", name);
    } finally {
      writeFileSync(file, original);
    }
    clean();
    assert.equal(run().status, 0, name + ": restored test must pass");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
  clean();
}
