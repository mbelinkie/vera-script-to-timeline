import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { acceptanceReady, assertPreWorkCheck, assertDependenciesResolved, assertClaimAvailable, latestClaim, parseArguments, parseDependencies, routingProfile } from "./roadmap.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Ready requires the literal level-two pre-work heading", () => {
  assert.throws(() => assertPreWorkCheck("## Acceptance criteria\n\n- [ ] Works"), /## Pre-work check/);
  assert.throws(() => assertPreWorkCheck("### Pre-work check\n\nAnswered"), /## Pre-work check/);
  assert.throws(() => assertPreWorkCheck("A mention of ## Pre-work check is not a heading"), /## Pre-work check/);
  assert.doesNotThrow(() => assertPreWorkCheck("## Pre-work check\r\n\r\n1. Answer\r\n\r\n## Dependencies"));
});

test("acceptance heading permits a parenthetical clarification without changing the approved issue", () => {
  assert.equal(acceptanceReady("## Acceptance criteria (all required for #401 delivery)\n\n- [ ] Works"), true);
  assert.equal(acceptanceReady("## Acceptance criteria\n\n- [ ] Works"), true);
  assert.equal(acceptanceReady("## Acceptance criteria (all required)\nNo criteria"), false);
  assert.equal(acceptanceReady("## Not Acceptance criteria\n- [ ] Works"), false);
});

test("accepts the approved Acceptance heading with a plain nonempty bullet", () => {
  assert.equal(acceptanceReady("## Acceptance\n\n- Create the live receiver"), true);
});

test("parses commands and flags", () => {
  const parsed = parseArguments(["claim", "12", "--model", "gpt-5.6-terra", "--effort", "high"]);
  assert.equal(parsed.command, "claim");
  assert.deepEqual(parsed.positionals, ["12"]);
  assert.equal(parsed.flags.get("effort"), "high");
});

test("accepts qualified acceptance criteria headings with checklist or numbered criteria", () => {
  assert.equal(acceptanceReady("## Acceptance criteria (all required before closing #396)\n\n- [ ] Works"), true);
  assert.equal(acceptanceReady("### Acceptance criteria (bounded scope)\n\n1. Works"), true);
  assert.equal(acceptanceReady("## Acceptance criteria\n\n- [ ] Works"), true);
});

test("rejects non-parenthetical heading suffixes, malformed qualifiers, and missing criteria", () => {
  assert.equal(acceptanceReady("## Acceptance criteria extra\n\n- [ ] Works"), false);
  assert.equal(acceptanceReady("## Acceptance criteria (unfinished\n\n- [ ] Works"), false);
  assert.equal(acceptanceReady("## Acceptance criteria (valid)\n\nThis is prose only."), false);
  assert.equal(acceptanceReady("## Acceptance\n\n- [ ]"), false);
  assert.equal(acceptanceReady("## Acceptance\n\n## Scope\n\n- [ ] Scope item"), false);
  assert.equal(acceptanceReady("## Acceptance criteria\n\nNo criteria here.\n\n## Handoff\n\n- [ ] Handoff item"), false);
});

test("reads one routing profile from the labels", () => {
  assert.deepEqual(routingProfile(["model:terra", "effort:high"]), { expectedModel: "terra", expectedEffort: "high" });
});

test("rejects missing, duplicate or unsupported routing labels", () => {
  assert.throws(() => routingProfile(["effort:high"]), /exactly one/);
  assert.throws(() => routingProfile(["model:luna", "model:terra", "effort:high"]), /exactly one/);
  assert.throws(() => routingProfile(["model:terra", "effort:ultra"]), /unsupported/);
});

test("uses the latest claim marker", () => {
  const comments = [{ body: '<!-- vera-claim {"state":"active","task":"one"} -->' }, { body: '<!-- vera-claim {"state":"released","task":"one"} -->' }];
  assert.equal(latestClaim(comments).state, "released");
  assert.doesNotThrow(() => assertClaimAvailable(comments));
  assert.throws(() => assertClaimAvailable([{ body: '<!-- vera-claim {"state":"active","task":"task-one"} -->' }]), /already claimed by task-one/);
});

test("preserves exclusive ownership across Luna-to-Terra and Terra-to-Sol escalation markers", () => {
  const comments = [
    {
      body: '<!-- vera-claim {"state":"active","model":"gpt-5.6-luna","task":"luna-task"} -->',
    },
    {
      body: 'Confirmed evidence: scope exceeded.\n<!-- vera-claim {"state":"released","model":"gpt-5.6-luna","task":"luna-task"} -->',
    },
    {
      body: '<!-- vera-claim {"state":"active","model":"gpt-5.6-terra","task":"terra-task"} -->',
    },
    {
      body: 'Confirmed evidence: architecture boundary found.\n<!-- vera-claim {"state":"released","model":"gpt-5.6-terra","task":"terra-task"} -->',
    },
    {
      body: '<!-- vera-claim {"state":"active","model":"gpt-5.6-sol","task":"sol-task"} -->',
    },
  ];

  assert.deepEqual(latestClaim(comments), {
    state: "active",
    model: "gpt-5.6-sol",
    task: "sol-task",
  });
  assert.throws(() => assertClaimAvailable(comments), /already claimed by sol-task/);
});

test("parses no dependencies and same-repository blockers", () => {
  assert.deepEqual(parseDependencies("## Dependencies\n\nNone", "owner/repo"), []);
  assert.deepEqual(parseDependencies("## Dependencies\n\n- Blocked by #12\n- Blocked by #13", "owner/repo"), [
    { repository: "owner/repo", number: 12 },
    { repository: "owner/repo", number: 13 },
  ]);
});

test("parses cross-roadmap dependency references", () => {
  assert.deepEqual(
    parseDependencies(
      "### Dependencies\n\n- Blocked by mbelinkie/vera-script-to-timeline#13\n- Blocked by https://github.com/mbelinkie/vera-research-video-clips/issues/14",
      "owner/repo",
    ),
    [
      { repository: "mbelinkie/vera-script-to-timeline", number: 13 },
      { repository: "mbelinkie/vera-research-video-clips", number: 14 },
    ],
  );
});

test("rejects prose and duplicate dependency declarations", () => {
  assert.throws(() => parseDependencies("## Dependencies\n\nComplete the design first.", "owner/repo"), /must use/);
  assert.deepEqual(parseDependencies("## Dependencies\n\n- Blocked by #12\n- Blocked by #12", "owner/repo"), [
    { repository: "owner/repo", number: 12 },
  ]);
});

test("requires every dependency to be closed and Done", () => {
  const resolved = {
    repository: "owner/repo",
    number: 12,
    issueState: "CLOSED",
    projectStatus: "Done",
    resolved: true,
  };
  assert.deepEqual(assertDependenciesResolved([resolved]), [resolved]);
  assert.throws(
    () =>
      assertDependenciesResolved([
        {
          ...resolved,
          number: 13,
          issueState: "OPEN",
          projectStatus: "In review",
          resolved: false,
        },
        {
          ...resolved,
          number: 14,
          issueState: "CLOSED",
          projectStatus: "In review",
          resolved: false,
        },
      ]),
    /owner\/repo#13 \(OPEN\/In review\).*owner\/repo#14 \(CLOSED\/In review\)/,
  );
});

test("inspect, ready, and claim preflight before GraphQL reads and again before mutation", (t) => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), "vera-roadmap-preflight-test-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const fakeGh = path.join(temporary, "gh");
  const logPath = path.join(temporary, "calls.log");
  const fakeSource = `#!/usr/bin/env node
const fs = require("node:fs");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\\n");
const query = args.find((value) => value.startsWith("query=")) || "";
const approved = process.env.FAKE_CHAT_APPROVED === "true";
const nativeWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (text) => {
  if (query.includes("RoadmapIssue")) {
    const result = JSON.parse(text);
    const issue = result.data.repository.issue;
    if (approved) issue.labels.nodes.push({name:"chat-reviewed"});
    for (const name of JSON.parse(process.env.FAKE_LABELS)) issue.labels.nodes.push({name});
    if (process.env.FAKE_PRIORITY) {
      issue.projectItems.nodes[0].fieldValues.nodes.push({name:process.env.FAKE_PRIORITY,field:{name:"Priority"}});
    }
    return nativeWrite(JSON.stringify(result));
  }
  return nativeWrite(text);
};
if (query.includes("RoadmapRateLimit")) {
  process.stdout.write('HTTP/2 200 OK\\nX-RateLimit-Limit: 5000\\nX-RateLimit-Remaining: 50\\nX-RateLimit-Used: 4950\\nX-RateLimit-Reset: 1788215569\\nX-RateLimit-Resource: graphql\\n\\n{"data":{"rateLimit":{"limit":5000,"remaining":50,"used":4950,"resetAt":"2026-08-31T22:32:49Z","cost":1}}}');
} else if (query.includes("RoadmapIssue")) {
  const status = process.env.FAKE_ROADMAP_STATUS;
  process.stdout.write(JSON.stringify({data:{repository:{issue:{id:"issue-id",number:23,title:"Test issue",url:"https://github.com/mbelinkie/vera-script-to-timeline/issues/23",state:"OPEN",body:process.env.FAKE_ISSUE_BODY || "## Pre-work check\\n\\n1. Answer\\n\\n## Acceptance criteria\\n\\n- [ ] Works\\n\\n## Dependencies\\n\\nNone",labels:{nodes:[{name:"model:sol"},{name:"effort:high"}]},comments:{nodes:[]},projectItems:{nodes:[{id:"item-id",project:{id:"project-id",number:2,title:"Roadmap"},fieldValues:{nodes:[{name:status,field:{name:"Status"}}]}}]}}},user:{projectV2:{id:"project-id",number:2,title:"Roadmap",field:{id:"status-field",name:"Status",options:[{id:"ready-option",name:"Ready"},{id:"progress-option",name:"In progress"}]}}},rateLimit:{limit:5000,remaining:49,used:4951,resetAt:"2026-08-31T22:32:49Z",cost:1}}}));
} else if (query.includes("RoadmapLifecycle")) {
  process.stdout.write('{"data":{"status":{"projectV2Item":{"id":"item-id"}}}}');
} else if (args[0] === "api" && args[1] === "repos/mbelinkie/vera-script-to-timeline/issues/23") {
  process.stdout.write(JSON.stringify({
    number:23, title:"Test issue", state:"open",
    body:"## Acceptance criteria\\n\\n- [ ] Works\\n\\n## Dependencies\\n\\nNone",
    labels:[{name:"model:sol"},{name:"effort:high"}, ...(approved ? [{name:"chat-reviewed"}] : [])], comments:approved ? 1 : 0,
    repository_url:"https://api.github.com/repos/mbelinkie/vera-script-to-timeline",
    html_url:"https://github.com/mbelinkie/vera-script-to-timeline/issues/23"
  }));
} else if (args[0] === "api" && args[1] === "--paginate") {
  const body = "## Acceptance criteria\\n\\n- [ ] Works\\n\\n## Dependencies\\n\\nNone";
  const record = {revision:crypto.createHash("sha256").update(JSON.stringify(["Test issue",body])).digest("hex"),producer:"mbelinkie",promptVersion:"1",reviewedAt:"2026-11-02T02:59:16.691Z"};
  process.stdout.write(JSON.stringify([approved ? [{id:12,user:{login:"mbelinkie"},html_url:"https://example.invalid/review",created_at:"2026-11-02T02:59:16Z",updated_at:"2026-11-02T02:59:16Z",performed_via_github_app:null,body:"<!-- VERA_CHAT_REVIEW_V1 "+JSON.stringify(record)+" -->"}] : []]));
} else if (args[0] === "api" && args[1] === "rate_limit") {
  process.stdout.write('{"limit":5000,"remaining":50,"used":4950,"reset":1788215569}');
} else if (args[0] === "issue" && args[1] === "comment") {
  process.stdout.write("https://example.invalid/comment");
} else {
  process.stderr.write("Unexpected fake gh call: " + JSON.stringify(args));
  process.exitCode = 1;
}
`;
  writeFileSync(fakeGh, fakeSource);
  chmodSync(fakeGh, 0o755);

  const run = (command, status, expectedExit = 0, approved = false, issueBody = "", classification = {}) => {
    writeFileSync(logPath, "");
    const lockPath = path.join(temporary, `${command[0]}.lock`);
    const result = spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", "roadmap.mjs"), ...command], {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${temporary}${path.delimiter}${process.env.PATH}`,
        FAKE_GH_LOG: logPath,
        FAKE_ROADMAP_STATUS: status,
        FAKE_CHAT_APPROVED: String(approved),
        FAKE_ISSUE_BODY: issueBody,
        FAKE_LABELS: JSON.stringify(classification.labels ?? []),
        FAKE_PRIORITY: classification.priority ?? "",
        VERA_ROADMAP_LOCK_PATH: lockPath,
      },
    });
    assert.equal(result.status, expectedExit, result.stderr);
    if (classification.error) assert.match(result.stderr, classification.error);
    return readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  };

  const inspectCalls = run(["inspect", "23"], "Ready");
  assert.match(inspectCalls[0].join(" "), /RoadmapRateLimit/);
  assert.match(inspectCalls[1].join(" "), /RoadmapIssue/);

  const readyCalls = run(["ready", "23"], "Ready");
  assert.match(readyCalls[0].join(" "), /RoadmapRateLimit/);
  assert.match(readyCalls[1].join(" "), /RoadmapIssue/);
  assert.match(readyCalls[2].join(" "), /RoadmapRateLimit/);
  assert.match(readyCalls.at(-1).join(" "), /RoadmapLifecycle/);

  const rejectedCalls = run(
    ["ready", "23"], "Ready", 1, false,
    "## Acceptance criteria\n\n- [ ] Works\n\n## Dependencies\n\nNone",
  );
  assert.equal(rejectedCalls.some((args) => args.join(" ").includes("RoadmapLifecycle")), false);

  const claimCalls = run(["claim", "23", "--branch", "codex/test"], "Ready");
  assert.match(claimCalls[0].join(" "), /RoadmapRateLimit/);
  assert.match(claimCalls[1].join(" "), /RoadmapIssue/);
  assert.equal(claimCalls.some((args) => args.includes("--paginate")), false, "claim needs no approval record");
  assert.match(claimCalls.at(-1).join(" "), /RoadmapLifecycle/);

  for (const command of [["ready", "23"], ["claim", "23", "--branch", "codex/test"]]) {
    const mutations = (calls) => calls.filter((args) => args.join(" ").includes("RoadmapLifecycle")).length;
    const classified = { labels: ["type:bug", "severity:medium", "priority:P2"], priority: "P2" };
    assert.equal(mutations(run(command, "Ready", 0, false, "", classified)), 1);
    assert.equal(mutations(run(command, "Ready", 1, false, "", {
      labels: ["bug"], error: /type:bug.*severity:medium.*priority:P2/,
    })), 0);
    assert.equal(mutations(run(command, "Ready", 1, false, "", {
      ...classified, priority: "P1", error: /Project Priority/,
    })), 0);
  }
});

test("dependency lines accept notes, other wording, checkboxes and lists", () => {
  const parse = (section) => parseDependencies(`## Dependencies\n\n${section}`, "mbelinkie/vera-research-video-clips");
  assert.deepEqual(parse("- Blocked by #625\n- Blocked by #750 (restore the locked baseline first)"), [
    { repository: "mbelinkie/vera-research-video-clips", number: 625 },
    { repository: "mbelinkie/vera-research-video-clips", number: 750 },
  ]);
  assert.deepEqual(parse("- [x] Depends on: #1, #2 and vera-script-to-timeline#3. See #99 for context."), [
    { repository: "mbelinkie/vera-research-video-clips", number: 1 },
    { repository: "mbelinkie/vera-research-video-clips", number: 2 },
    { repository: "mbelinkie/vera-script-to-timeline", number: 3 },
  ]);
  assert.deepEqual(parse("Requires https://github.com/mbelinkie/vera-script-to-timeline/issues/1868 — exporter\nAfter #7."), [
    { repository: "mbelinkie/vera-script-to-timeline", number: 1868 },
    { repository: "mbelinkie/vera-research-video-clips", number: 7 },
  ]);
  assert.deepEqual(parse("- Blocked by #5\n\nThe design note is in the PR."), [{ repository: "mbelinkie/vera-research-video-clips", number: 5 }]);
  assert.deepEqual(parse("- None yet."), []);
  assert.throws(() => parse("- Blocked by the design review"), /Invalid dependency target/);
  assert.throws(() => parse("Complete the design first."), /must use/);
});
