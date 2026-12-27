// #1739: opt-in negative controls. Only mutate an owned, disposable,
// unprivileged Linux validation checkout. Restore each source before rerunning.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/") && process.getuid() !== 0, "Use the managed Linux checkout");
const clean = () => assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(), "");
clean();

const auth = "project-authorization";
const host = "project-service-host";
const projection = "projects trusted names only for the requested active authors";
const names = "normalizes explicit human names";
const identity = "looks up optional names only by exact trusted issuer and subject";
const member = (label, before, after) => ({ label, pkg: auth, file: "src/service.ts",
  test: "test/authorization.test.ts", pattern: projection, before, after });
const name = (label, before, after) => ({ ...member(label, before, after), pattern: names });
const qa = (label, before, after) => ({ label, pkg: host, file: "src/qa-identity.ts",
  test: "test/qa-identity.test.ts", pattern: identity, before, after });
const cases = [
  member("project scope", "WHERE m.project_id=$1 AND m.active=true AND a.disabled_at IS NULL",
    "WHERE $1::uuid IS NOT NULL AND m.active=true AND a.disabled_at IS NULL"),
  member("requested actors", " AND m.actor_id = ANY($2::uuid[])", " AND $2::uuid[] IS NOT NULL"),
  member("active members", "WHERE m.project_id=$1 AND m.active=true AND a.disabled_at IS NULL",
    "WHERE m.project_id=$1 AND a.disabled_at IS NULL"),
  member("disabled actors", "WHERE m.project_id=$1 AND m.active=true AND a.disabled_at IS NULL",
    "WHERE m.project_id=$1 AND m.active=true"),
  member("confidential roster role", 'principal, "manage_members", async (db) =>\n      await this.activeMemberProjection',
    'principal, "view_history", async (db) =>\n      await this.activeMemberProjection'),
  member("verified identity join", "resolveTrustedDisplayName(this.identity, m.issuer, m.subject)",
    'resolveTrustedDisplayName(this.identity, "https://other.example.test", m.subject)'),
  qa("exact identity issuer", "actor.issuer === issuer && actor.subject === subject", "actor.subject === subject"),
  qa("exact identity subject", "actor.issuer === issuer && actor.subject === subject", "actor.issuer === issuer"),
  name("unsafe control names", 'typeof value !== "string" || /[\\p{Cc}\\p{Cf}]/u.test(value)', 'typeof value !== "string"'),
  name("unsafe email/UUID names", "/@|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(name)", "false"),
  name("bounded names", "name.length > 100", "false"),
];

function run(c, expected) {
  const result = spawnSync(process.execPath, [root + "node_modules/vitest/vitest.mjs",
    "run", "--maxWorkers=1", c.test, "-t", c.pattern], {
    cwd: root + "packages/" + c.pkg, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const output = (result.stdout ?? "") + (result.stderr ?? "");
  console.log(output);
  console.log("EXIT", result.status);
  assert.equal(result.status, expected, c.label);
  if (expected === 1) {
    assert.ok(output.includes(c.pattern) && /AssertionError|expected .* to /iu.test(output),
      c.label + " must fail the intended regression assertion");
    assert.doesNotMatch(output, /Failed Suites|Tests\s+no tests|Cannot find module/u);
  }
}
for (const c of cases) {
  const file = root + "packages/" + c.pkg + "/" + c.file;
  const source = readFileSync(file, "utf8");
  assert.equal(source.split(c.before).length, 2, c.label + " mutation anchor");
  console.log("MUTANT", c.label);
  try {
    writeFileSync(file, source.replace(c.before, c.after));
    run(c, 1);
  } finally {
    writeFileSync(file, source);
  }
  assert.equal(readFileSync(file, "utf8"), source);
  console.log("RESTORED", c.label);
  run(c, 0);
  clean();
}
