import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL, fileURLToPath } from "node:url";

import { testWorkspaces } from "./ci-workspace-tests.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const workflow = readFileSync(new URL("../.github/workflows/validate.yml", import.meta.url), "utf8");
const HOST = "@vera/project-service-host";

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
  assert.match(others, /npm run test:typescript:others/);
  const excluded = [...root_script["test:typescript:others"].matchAll(/--except (\S+)/g)].map((m) => m[1]);
  assert.equal(root_script["test:typescript"],
    `npm run test --workspaces --if-present && ${root_script["test:typescript:root"]}`,
    "test:typescript:root must match the root tests in test:typescript");
  assert.deepEqual(excluded, [HOST], "only service-host may be excluded from the catch-all job");
  // service-host is covered by the sharded job, once per shard, and not by the catch-all.
  const sharded = job("service-host");
  assert.match(sharded, /shard: \[1, 2\]/);
  assert.match(sharded, new RegExp(`npm run test -w ${HOST} -- --shard=\\$\\{\\{ matrix\\.shard \\}\\}/2`));
  assert.doesNotMatch(others, /project-service-host/);
});

test("the required result job needs every test job", () => {
  assert.match(job("result"), /name: TypeScript and Python/);
  assert.match(workflow, /needs: \[classify, docs-only, checks, service-host, python, fidelity, fidelity-r30-r36, c0, df-draft-guard, df-lift-drift, seed\]/);
  assert.match(job("result"), /full\) \[ "\$CHECKS" = success \] &&/);
  for (const [flag, result] of [["SERVICE_HOST", "SERVICE_HOST"], ["PYTHON", "PYTHON"], ["DESIGN", "FIDELITY"],
    ["LIFT", "LIFT"], ["DESIGN", "SEED"]]) {
    assert.match(job("result"), new RegExp(`expect "\\$RUN_${flag}" "\\$${result}"`), `${result} is checked against ${flag}`);
  }
  for (const result of ["REVISIONS", "C0"]) assert.match(job("result"), new RegExp(`report "\\$${result}"`), `${result} is checked`);
  // Selected means success; deselected means skipped, and only a pull request may deselect.
  assert.match(job("result"), /if \[ "\$1" = true \]; then \[ "\$2" = success \]\n\s+elif \[ "\$1" = false \] && \[ "\$GITHUB_EVENT_NAME" = pull_request \]; then \[ "\$2" = skipped \]\n\s+else false; fi/);
});

test("each gated job runs exactly when its area is selected (scripts/ci-areas.mjs)", () => {
  const full = "needs.classify.outputs.route == 'full'";
  assert.match(job("checks"), new RegExp(`if: \\$\\{\\{ ${full} \\}\\}`), "lint, types and other tests always run");
  for (const [id, area] of [["service-host", "service_host"], ["python", "python"], ["fidelity", "design"],
    ["seed", "design"]]) {
    assert.ok(job(id).includes(`if: \${{ ${full} && needs.classify.outputs.${area} == 'true' }}`), `${id} is gated on ${area}`);
  }
  const reports = `github.event_name != 'pull_request' && ${full} && needs.classify.outputs.design == 'true' }}`;
  assert.ok(job("fidelity-r30-r36").includes(`if: \${{ ${reports}`), "the design-only report is skipped on pull requests");
  assert.ok(job("c0").includes(`if: \${{ always() && ${reports}`));
  // Areas come from the base branch's classifier; without it, everything runs.
  assert.match(job("classify"), /\[ -f trusted\/scripts\/ci-areas\.mjs \]; then\n\s+cd candidate && node \.\.\/trusted\/scripts\/ci-areas\.mjs/);
  assert.match(job("classify"), /printf 'python=true\\nservice_host=true\\ndesign=true\\nlift=true\\n'/);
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

test("timezones is an independent main and manual job, without Chromium or suppressed failures", () => {
  const timezones = job("timezones");
  assert.match(timezones, /^ {4}if: \$\{\{ github\.event_name != 'pull_request' \}\}$/m);
  assert.match(timezones, /^ {4}runs-on: ubuntu-24\.04$/m);
  assert.match(timezones, /^ {6}- uses: \.\/\.github\/actions\/setup$/m);
  assert.match(timezones, /^ {8}run: npm run test:timezones$/m);
  assert.doesNotMatch(timezones, /\bneeds:|chromium:\s*["']?true|continue-on-error|\|\|\s*true/);
  assert.doesNotMatch(job("result"), /\btimezones\b/);
});
