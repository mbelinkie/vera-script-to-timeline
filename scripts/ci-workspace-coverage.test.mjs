import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { URL, fileURLToPath } from "node:url";

import { testWorkspaces } from "./ci-workspace-tests.mjs";
import { TIMEZONES } from "./test-timezones.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const workflow = readFileSync(new URL("../.github/workflows/validate.yml", import.meta.url), "utf8");
const HOST = "@vera/project-service-host";
const CAPTURE = "@vera/public-page-capture";

function job(id) {
  const match = workflow.match(new RegExp(`^  ${id}:\\n([\\s\\S]*?)(?=^  \\S|(?![\\s\\S]))`, "m"));
  assert.ok(match, `validate.yml has no job ${id}`);
  return match[1];
}

test("every workspace with a test script is covered by exactly one CI job group", () => {
  const workspaces = testWorkspaces(root);
  assert.ok(workspaces.includes(HOST));
  const others = job("checks");
  // The first job runs every workspace except the excluded ones, by exclusion.
  const root_script = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  // Its two shares are page capture alone, and everything but page capture.
  assert.ok(workspaces.includes(CAPTURE));
  assert.deepEqual([...others.matchAll(/^ {12}run: (.+)$/gm)].map((m) => m[1]),
    [`npm run test -w ${CAPTURE}`, `npm run test:typescript:others -- --except ${CAPTURE}`]);
  assert.match(others, /run: VITEST_MAX_WORKERS=1 \$\{\{ matrix\.run \}\}$/m);
  const excluded = [...root_script["test:typescript:others"].matchAll(/--except (\S+)/g)].map((m) => m[1]);
  assert.equal(root_script["test:typescript"],
    `npm run test --workspaces --if-present && ${root_script["test:typescript:root"]}`,
    "test:typescript:root must match the root tests in test:typescript");
  assert.deepEqual(excluded, [HOST], "only service-host may be excluded from the catch-all job");
  // service-host is covered by the sharded job, once per shard, and not by the catch-all.
  const sharded = job("service-host");
  assert.match(sharded, /^ {4}name: Service host tests \(\$\{\{ matrix\.shard \}\}\/6\)$/m);
  assert.match(sharded, /^ {8}shard: \[1, 2, 3, 4, 5, 6\]$/m);
  assert.match(sharded, new RegExp(`npm run test -w ${HOST} -- --shard=\\$\\{\\{ matrix\\.shard \\}\\}/6$`, "m"));
  assert.doesNotMatch(others, /project-service-host/);
});

test("the service-host shards together run every test file exactly once", async () => {
  const { BalancedSequencer } = await import("../packages/project-service-host/vitest.config.ts");
  const host = fileURLToPath(new URL("../packages/project-service-host", import.meta.url));
  const files = readdirSync(`${host}/test`, { recursive: true }).filter((name) => name.endsWith(".test.ts"))
    .map((name) => ({ moduleId: `${host}/test/${name}` }));
  assert.ok(files.length > 50);
  const shards = await Promise.all([1, 2, 3, 4, 5, 6].map((index) =>
    new BalancedSequencer({ config: { root: host, shard: { index, count: 6 } } }).shard(files)));
  assert.ok(shards.every((shard) => shard.length));
  assert.deepEqual(shards.flat().map((file) => file.moduleId).sort(), files.map((file) => file.moduleId).sort());
});

test("the required result job needs every test job", () => {
  assert.match(job("result"), /name: TypeScript and Python/);
  assert.match(workflow, /needs: \[classify, gate, docs-only, checks, media-qualification, service-host, python, fidelity, fidelity-r30-r36, c0, df-draft-guard, df-lift-drift, seed\]/);
  assert.match(job("result"), /full\) \[ "\$CHECKS" = success \] &&/);
  assert.match(job("result"), /\[ "\$MEDIA_QUALIFICATION" = success \] &&/);
  assert.match(job("media-qualification"), /run: uv run --frozen python scripts\/check_media_qualification\.py\n/);
  assert.match(job("media-qualification"), /if: \$\{\{ needs\.classify\.outputs\.route == 'full' \}\}/);
  for (const [flag, result] of [["SERVICE_HOST", "SERVICE_HOST"], ["PYTHON", "PYTHON"], ["FIDELITY", "FIDELITY"],
    ["LIFT", "LIFT"], ["DESIGN", "SEED"]]) {
    assert.match(job("result"), new RegExp(`expect "\\$RUN_${flag}" "\\$${result}"`), `${result} is checked against ${flag}`);
  }
  for (const result of ["REVISIONS", "C0"]) assert.match(job("result"), new RegExp(`report "\\$${result}"`), `${result} is checked`);
  // Selected means success; deselected means skipped, and only a pull request may deselect.
  assert.match(job("result"), /if \[ "\$1" = true \]; then \[ "\$2" = success \]\n\s+elif \[ "\$1" = false \] && \[ "\$GITHUB_EVENT_NAME" = pull_request \]; then \[ "\$2" = skipped \]\n\s+else false; fi/);
});

test("the fast gate runs the quick checks and every test job waits for it", () => {
  const gate = job("gate");
  for (const script of ["check:contracts-generated", "lint:python", "typecheck:python", "test:typescript:root",
    "lint:typescript", "typecheck:typescript"]) assert.ok(gate.includes(`npm run ${script}`), script);
  // No `if` and no `needs`: it always runs, and does not add a turn in the runner queue.
  assert.doesNotMatch(gate, /^ {4}(if|needs):|continue-on-error/m);
  for (const id of ["checks", "media-qualification", "service-host", "python", "fidelity", "seed", "df-lift-drift", "fidelity-r30-r36"]) {
    assert.match(job(id), /^ {4}needs: \[classify, gate\]$/m, id);
    // A status function would let the job start after a failed gate.
    assert.doesNotMatch(job(id).match(/^ {4}if: .*$/m)[0], /always\(|failure\(|cancelled\(/, id);
  }
  assert.match(job("c0"), /^ {4}needs: \[classify, gate, /m);
});

test("the required job's script fails whenever the gate did not succeed", () => {
  assert.match(job("result"), /^ {4}if: \$\{\{ always\(\) \}\}$/m);
  assert.match(job("result"), /GATE: \$\{\{ needs\.gate\.result \}\}/);
  const shell = job("result").match(/^ {8}run: \|\n((?:^ {10}.*\n?)+)/m)[1].replace(/^ {10}/gm, "");
  const passed = { GITHUB_EVENT_NAME: "pull_request", ROUTE: "full", RUN_PYTHON: "true", RUN_SERVICE_HOST: "true",
    RUN_DESIGN: "true", RUN_LIFT: "true", RUN_FIDELITY: "true", CLASSIFY: "success", GATE: "success", DOCS: "skipped", CHECKS: "success",
    MEDIA_QUALIFICATION: "success",
    SERVICE_HOST: "success", PYTHON: "success", FIDELITY: "success", REVISIONS: "skipped", C0: "skipped",
    DF_GUARD: "success", LIFT: "success", SEED: "success" };
  const behind = Object.fromEntries(["CHECKS", "MEDIA_QUALIFICATION", "SERVICE_HOST", "PYTHON", "FIDELITY", "LIFT", "SEED"].map((name) => [name, "skipped"]));
  const deselected = { RUN_PYTHON: "false", RUN_SERVICE_HOST: "false", RUN_DESIGN: "false", RUN_LIFT: "false", RUN_FIDELITY: "false" };
  const docs = { ...behind, ...deselected, ROUTE: "docs", DOCS: "success" };
  const main = { GITHUB_EVENT_NAME: "push", DF_GUARD: "skipped", REVISIONS: "success", C0: "success" };
  const status = (env) => spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", shell],
    { env: { PATH: process.env.PATH, ...passed, ...env }, encoding: "utf8" }).status;
  for (const env of [{}, docs, main, { ...behind, ...deselected, CHECKS: "success", MEDIA_QUALIFICATION: "success" }]) {
    assert.equal(status(env), 0, JSON.stringify(env));
    for (const GATE of ["failure", "cancelled", "skipped", ""]) assert.equal(status({ ...env, GATE }), 1, `${GATE} ${JSON.stringify(env)}`);
  }
  assert.equal(status({ ...behind, GATE: "failure" }), 1);
  assert.equal(status(behind), 1, "skipped test jobs never pass while selected");
  // Design fidelity alone skipped on purpose passes; any other way of not succeeding fails.
  const pictures = { RUN_FIDELITY: "false", FIDELITY: "skipped" };
  assert.equal(status(pictures), 0, "an intended skip passes");
  for (const FIDELITY of ["skipped", "failure", "cancelled", ""]) assert.equal(status({ FIDELITY }), 1, `selected but ${FIDELITY}`);
  for (const FIDELITY of ["failure", "cancelled", ""]) assert.equal(status({ ...pictures, FIDELITY }), 1, `deselected but ${FIDELITY}`);
  for (const SEED of ["skipped", "failure", "cancelled"]) assert.equal(status({ ...pictures, SEED }), 1, `the design seed still counts: ${SEED}`);
  // GitHub reports the service-host matrix as one result: success only when every share succeeded.
  for (const SERVICE_HOST of ["skipped", "failure", "cancelled", ""]) assert.equal(status({ SERVICE_HOST }), 1, `a service-host share: ${SERVICE_HOST}`);
  assert.equal(status({ ...main, ...pictures }), 1, "main may not skip design fidelity");
  assert.equal(status({ ...main, ...behind, ...deselected, CHECKS: "success", MEDIA_QUALIFICATION: "success" }), 1, "main may not deselect an area");
});

test("each gated job runs exactly when its area is selected (scripts/ci-areas.mjs)", () => {
  const full = "needs.classify.outputs.route == 'full'";
  assert.match(job("checks"), new RegExp(`if: \\$\\{\\{ ${full} \\}\\}`), "the other workspaces' tests always run");
  for (const [id, area] of [["service-host", "service_host"], ["python", "python"],
    ["seed", "design"]]) {
    assert.ok(job(id).includes(`if: \${{ ${full} && needs.classify.outputs.${area} == 'true' }}`), `${id} is gated on ${area}`);
  }
  const reports = `github.event_name != 'pull_request' && ${full} && needs.classify.outputs.design == 'true' }}`;
  assert.ok(job("fidelity-r30-r36").includes(`if: \${{ ${reports}`), "the design-only report is skipped on pull requests");
  assert.ok(job("c0").includes(`if: \${{ always() && needs.gate.result == 'success' && ${reports}`));
  // Areas come from the base branch's classifier; without it, everything runs.
  assert.match(job("classify"), /\[ -f trusted\/scripts\/ci-areas\.mjs \]; then\n\s+cd candidate && node \.\.\/trusted\/scripts\/ci-areas\.mjs/);
  assert.match(job("classify"), /printf 'python=true\\nservice_host=true\\ndesign=true\\nlift=true\\nfidelity=true\\n'/);
});

test("design fidelity is skipped only when the classifier says so", () => {
  // `!= 'false'`: a base branch whose classifier has no such output runs it.
  const selected = "needs.classify.outputs.design == 'true' && needs.classify.outputs.fidelity != 'false' }}";
  assert.ok(job("fidelity").includes(`if: \${{ needs.classify.outputs.route == 'full' && ${selected}`));
  assert.ok(job("result").includes(`RUN_FIDELITY: \${{ ${selected}`));
  assert.ok(job("classify").includes("fidelity: ${{ steps.areas.outputs.fidelity }}"));
  assert.doesNotMatch(job("seed"), /outputs\.fidelity/);
});

test("the lift drift check regenerates every recipe with the bundled Inter (DF-05)", () => {
  assert.ok(job("df-lift-drift").includes("needs.classify.outputs.design == 'true' && needs.classify.outputs.lift != 'false' }}"));
  assert.match(job("result"), /expect "\$RUN_LIFT" "\$LIFT"/);
  assert.match(job("df-lift-drift"), /chromium: "true"/);
  assert.match(job("df-lift-drift"), /cp design\/fidelity\/fonts\/Inter\.ttc/);
  assert.match(job("df-lift-drift"), /node scripts\/df-lift\/regenerate\.mjs --check --ci/);
});

test("the draft guard runs on pull requests only, and result fails if it fails or is skipped on a PR", () => {
  assert.match(job("df-draft-guard"), /if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(job("df-draft-guard"), /issues: read/);
  assert.match(job("result"), /skipped\) \[ "\$GITHUB_EVENT_NAME" != pull_request \] \|\| exit 1/);
});

test("main runs coalesce by ref and only PR runs cancel in progress (#1420)", () => {
  assert.match(workflow, /^concurrency:\n {2}group: validate-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
});

test("timezone checkpoint is independent of Validate and runs only by schedule or manual dispatch", () => {
  assert.match(workflow, /^on:\n {2}pull_request:\n {2}workflow_dispatch:\n/m);
  // Main runs are started by the scheduler, not by every merge.
  const starter = readFileSync(new URL("../.github/workflows/main-validate.yml", import.meta.url), "utf8");
  assert.match(starter, /^ {4}- cron: '23 \*\/3 \* \* \*'$/m);
  assert.match(starter, /^ {2}push:\n {4}branches:\n {6}- main$/m);
  assert.match(starter, /^ {10}decision=\$\(node scripts\/main-run-due\.mjs "\$GITHUB_EVENT_NAME" "\$head" <<<"\$runs"\)$/m);
  assert.match(starter, /^ {10}gh workflow run validate\.yml --ref main$/m);
  assert.match(job("cover-new-head"), /gh workflow run main-validate\.yml --ref main/);
  assert.match(workflow, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(workflow, /^ {2}timezones:|npm run test:timezones/m);
  assert.doesNotMatch(job("result"), /\btimezones\b/);
  const checkpoint = readFileSync(new URL("../.github/workflows/timezones.yml", import.meta.url), "utf8");
  assert.match(checkpoint, /^name: Timezone checkpoint$/m);
  const triggers = checkpoint.match(/^on:\n([\s\S]*?)(?=^\S)/m);
  assert.ok(triggers);
  assert.equal(triggers[1].trimEnd(), [
    "  workflow_dispatch:",
    "    inputs:",
    "      expected_sha:",
    "        description: Full commit SHA that the selected ref must resolve to",
    "        required: true",
    "        type: string",
    "  schedule:",
    "    - cron: '17 8 * * *'",
  ].join("\n"));
  assert.match(checkpoint, /^permissions:\n {2}contents: read\n\njobs:\n {2}timezones:\n/m);
  const jobs = checkpoint.split("\njobs:\n")[1];
  assert.deepEqual([...jobs.matchAll(/^ {2}([\w-]+):/gm)].map(m => m[1]), ["timezones"]);
  assert.match(jobs, /^ {4}name: Browser-free TypeScript tests \(\$\{\{ matrix\.zone \}\}\)$/m);
  // One job per zone, none cancelled by another's failure, and no zone missing.
  const strategy = jobs.match(/^ {4}strategy:\n((?: {6,}.*\n)+)/m);
  assert.ok(strategy);
  assert.equal(strategy[1].trimEnd(), [
    "      fail-fast: false",
    "      matrix:",
    "        zone:",
    ...TIMEZONES.map(zone => "          - " + zone),
  ].join("\n"));
  assert.match(jobs, /^ {4}runs-on: ubuntu-24\.04$/m);
  assert.match(jobs, /^ {4}timeout-minutes: 90$/m);
  assert.match(jobs, /^ {6}- uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\.0\.1\n {8}with:\n {10}ref: \$\{\{ github\.sha \}\}\n {10}persist-credentials: false$/m);
  assert.match(jobs, /^ {6}- name: Verify checkpoint revision\n {8}shell: bash\n {8}env:$/m);
  assert.match(jobs, /^ {10}EVENT_NAME: \$\{\{ github\.event_name \}\}\n {10}EVENT_REF: \$\{\{ github\.ref \}\}\n {10}EVENT_SHA: \$\{\{ github\.sha \}\}\n {10}EXPECTED_SHA: \$\{\{ inputs\.expected_sha \}\}$/m);
  assert.match(jobs, /^ {6}- uses: \.\/\.github\/actions\/setup\n {6}- name: Run browser-free suites in \$\{\{ matrix\.zone \}\}\n {8}env:\n {10}VERA_TIMEZONE: \$\{\{ matrix\.zone \}\}\n {10}VITEST_MAX_WORKERS: 1\n {8}run: npm run test:timezones\s*$/m);
  assert.equal([...jobs.matchAll(/^ {6}- /gm)].length, 4);
  assert.ok(jobs.indexOf("- name: Verify checkpoint revision") > jobs.indexOf("actions/checkout@"));
  assert.ok(jobs.indexOf("- name: Verify checkpoint revision") < jobs.indexOf("./.github/actions/setup"));
  assert.doesNotMatch(checkpoint, /^concurrency:|\bneeds:|^\s+if:|chromium:\s*["']?true|continue-on-error|\|\|\s*true|(?:issues|statuses|contents):\s*write/m);
});

test("checkpoint revision guard rejects stale manual refs, wrong checkout and non-main schedule", () => {
  const checkpoint = readFileSync(new URL("../.github/workflows/timezones.yml", import.meta.url), "utf8");
  const block = checkpoint.match(/^ {6}- name: Verify checkpoint revision\n[\s\S]*?^ {8}run: \|\n((?:^ {10}.*\n)+)/m);
  assert.ok(block);
  const shell = block[1].replace(/^ {10}/gm, "");
  const rev = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(rev.status, 0, rev.stderr);
  const sha = rev.stdout.trim();
  assert.match(sha, /^[0-9a-f]{40}$/);
  const other = (sha[0] === "0" ? "1" : "0") + sha.slice(1);
  const manual = { EVENT_NAME: "workflow_dispatch", EVENT_REF: "refs/heads/topic",
    EVENT_SHA: sha, EXPECTED_SHA: sha };
  const schedule = { EVENT_NAME: "schedule", EVENT_REF: "refs/heads/main",
    EVENT_SHA: sha, EXPECTED_SHA: "" };
  for (const [fixture, status] of [
    [manual, 0], [schedule, 0],
    [{ ...manual, EVENT_REF: "refs/tags/checkpoint" }, 0],
    [{ ...manual, EXPECTED_SHA: other }, 1],
    [{ ...manual, EXPECTED_SHA: "" }, 1],
    [{ ...manual, EXPECTED_SHA: "not-a-sha" }, 1],
    [{ ...manual, EVENT_SHA: other, EXPECTED_SHA: other }, 1],
    [{ ...schedule, EVENT_SHA: other }, 1],
    [{ ...schedule, EVENT_SHA: "not-a-sha" }, 1],
    [{ ...schedule, EVENT_REF: "refs/heads/topic" }, 1],
    [{ ...manual, EVENT_NAME: "push" }, 1],
  ]) {
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", shell], {
      cwd: root, env: { ...process.env, ...fixture }, encoding: "utf8",
    });
    assert.equal(result.status, status, JSON.stringify(fixture) + "\n" + result.stderr);
    if (status === 0) assert.ok(result.stdout.includes(sha));
    else assert.ok(!result.stdout.includes("Timezone checkpoint:"));
  }
  const failedCheckout = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c",
    "git() { return 1; }\n" + shell], {
    cwd: root, env: { ...process.env, ...manual }, encoding: "utf8",
  });
  assert.equal(failedCheckout.status, 1);
  assert.ok(!failedCheckout.stdout.includes("Timezone checkpoint:"));
});
