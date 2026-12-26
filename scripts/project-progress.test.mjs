import assert from "node:assert/strict";
import test from "node:test";

import {
  buildProgressModel,
  buildSharedRoadmap,
  fetchNativeDependencies,
  fetchProjectItemsRest,
  loadProgressModel,
  parseProjectItems,
  requiredGraphqlReadBudget,
  resolveProjectRepositoryPath,
  summarizeCodeFiles,
} from "./project-progress-lib.mjs";
import { createGraphqlLimiter } from "./github-graphql-limit.mjs";


function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const projectData = {
  totalCount: 5,
  items: [
    {
      status: "In progress",
      labels: ["model:terra", "effort:high", "type:goal"],
      priority: "P0", size: "L", workstream: "Contracts and Compiler", acceptance: "Producer",
      content: { type: "Issue", number: 1, title: "Goal: Phase 1", url: "https://example.test/1" },
    },
    {
      status: "Done",
      labels: ["model:terra", "effort:high", "type:implementation"],
      priority: "P0", size: "L", workstream: "Packaging", acceptance: "Producer",
      content: { type: "Issue", number: 2, title: "Package writer and verification", url: "https://example.test/2" },
    },
    {
      status: "Blocked",
      labels: ["model:terra", "effort:high", "type:investigation"],
      priority: "P1", size: "M", workstream: "Resolve Integration", acceptance: "Producer",
      content: { type: "Issue", number: 3, title: "Fusion capability spike", url: "https://example.test/3" },
    },
    {
      status: "In review",
      labels: ["model:sol", "effort:high", "type:implementation"],
      priority: "P1", size: "M", workstream: "Product and UX", acceptance: "Producer",
      content: { type: "Issue", number: 4, title: "Approve the authoring prototype", url: "https://example.test/4" },
    },
    {
      status: "Inbox",
      labels: ["model:luna", "effort:medium", "type:investigation"],
      content: { type: "Issue", number: 5, title: "Untriaged operational spike", url: "https://example.test/5" },
    },
  ],
};

test("parses the authoritative board without counting goals as work", () => {
  const parsed = parseProjectItems(projectData);
  assert.equal(parsed.goals.length, 1);
  assert.equal(parsed.workItems.length, 4);
  assert.deepEqual(parsed.workItems[0], {
    repository: null, queueOrder: null, queueOrderInvalid: false, programMilestone: null, milestoneOrder: null, blockedBy: null, body: null, labels: projectData.items[1].labels,
    number: 2, title: "Package writer and verification", url: "https://example.test/2",
    status: "Done", type: "implementation", model: "terra", effort: "high",
    priority: "P0", size: "L", workstream: "Packaging", acceptance: "Producer",
  });
});

test("accepts the Deferred status and counts it as remaining, not done", () => {
  const data = clone(projectData);
  data.items[4].status = "Deferred";
  data.items[4].labels = ["model:terra", "effort:high", "type:implementation"];
  const model = buildProgressModel(parseProjectItems(data)); // used to throw "unsupported project status"
  assert.equal(model.statusCounts.Deferred, 1);
  assert.equal(model.doneCount, 1);
});

test("calculates exact done and remaining scope from actionable board issues", () => {
  const model = buildProgressModel(parseProjectItems(projectData));
  assert.equal(model.totalWork, 4);
  assert.equal(model.doneCount, 1);
  assert.equal(model.remainingCount, 3);
  assert.equal(model.completionPercent, 25);
  assert.equal(model.statusCounts.Done, 1);
  assert.equal(model.statusCounts.Blocked, 1);
  assert.equal(model.statusCounts["In review"], 1);
  assert.equal(model.statusCounts.Inbox, 1);
  assert.deepEqual(model.workstreams.map((group) => [group.name, group.items.length]), [
    ["Packaging", 1], ["Product and UX", 1], ["Resolve Integration", 1], ["Unassigned", 1],
  ]);
  assert.deepEqual(model.metadataGaps, { workstream: 1, priority: 1, size: 1, acceptance: 1 });
});

test("counts tracked source lines and separates production code", () => {
  assert.deepEqual(summarizeCodeFiles([
    { path: "apps/web/src/main.ts", contents: "one\n\nthree\n" },
    { path: "apps/web/src/main.test.ts", contents: "one\ntwo\n" },
    { path: "packages/contracts/src/generated/contracts.ts", contents: "one\ntwo\n" },
    { path: "scripts/tool.mjs", contents: "one\n" },
    { path: "README.md", contents: "not\ncode\n" },
  ]), { total: 8, production: 3 });
});

test("allows the actual research checkout path to override its portable default", () => {
  assert.equal(
    resolveProjectRepositoryPath("/dashboard", {
      repositoryPath: "../VERA Research Video Clips",
      repositoryPathEnv: "VERA_RESEARCH_REPOSITORY",
    }, { VERA_RESEARCH_REPOSITORY: "/projects/research" }),
    "/projects/research",
  );
  assert.equal(
    resolveProjectRepositoryPath("/dashboard", {
      repositoryPath: "../VERA Research Video Clips",
      repositoryPathEnv: "VERA_RESEARCH_REPOSITORY",
    }, {}),
    "/VERA Research Video Clips",
  );
});

test("budgets live Project reads from preflight item counts and the configured page cap", () => {
  const projects = [{ projectNumber: 1 }, { projectNumber: 2 }];
  assert.equal(requiredGraphqlReadBudget(projects, { 1: 115, 2: 197 }), 2_003);
  assert.equal(requiredGraphqlReadBudget(projects, { 1: 500, 2: 500 }), 5_003);
  assert.equal(requiredGraphqlReadBudget(projects, { 1: 115, 2: 506 }), 4_003);
  assert.throws(
    () => requiredGraphqlReadBudget(projects, { 1: 115 }),
    /did not return a valid item count for project #2/,
  );
});

test("fails closed on incomplete or ambiguous board data", () => {
  assert.throws(() => parseProjectItems({ ...projectData, totalCount: 6 }), /received 5 of 6 items/);
  for (const [field, replacement, pattern] of [
    ["status", "Paused", /unsupported project status: Paused/],
    ["content", { type: "DraftIssue", title: "Draft" }, /must be a GitHub Issue/],
  ]) {
    const items = clone(projectData.items);
    items[0][field] = replacement;
    assert.throws(() => parseProjectItems({ totalCount: 5, items }), pattern);
  }
  const items = clone(projectData.items);
  items[1].content.number = 1;
  assert.throws(() => parseProjectItems({ totalCount: 5, items }), /Duplicate project issue #1/);
});

test("excludes Project PR cards without hiding malformed issue cards", () => {
  const pr = { content: { type: "PullRequest", number: 414, title: "Dashboard" } };
  const parsed = parseProjectItems({ items: [...projectData.items, pr], totalCount: 6 });
  assert.equal(parsed.workItems.length, 4);
  assert.throws(() => parseProjectItems({ items: [pr, { content: { type: "Issue" } }], totalCount: 2 }), /missing its number/);
  assert.throws(() => parseProjectItems({ items: [pr], totalCount: 2 }), /incomplete/);
});

test("the exact #361 operations control needs no implementation route labels", () => {
  const control = { status: "In progress", labels: [], content: { type: "Issue", number: 361,
    title: "CI control", url: "https://github.com/mbelinkie/vera-script-to-timeline/issues/361" } };
  const row = parseProjectItems({ items: [control], totalCount: 1 }).workItems[0];
  assert.equal(row.type, "operations-control");
  assert.equal(row.model, "n/a");
  control.content.url = "https://github.com/mbelinkie/vera-script-to-timeline/issues/362";
  const other = parseProjectItems({ items: [control], totalCount: 1 }).workItems[0];
  assert.equal(other.type, "invalid");
  assert.match(other.labelProblem, /exactly one type label \(has none\)/);
});

// One issue with two type labels used to reject the whole Project, which stopped Conductor's board.
test("an issue with bad routing labels stays visible, is flagged, and leaves the other cards alone", () => {
  for (const [labels, field, problem] of [
    [["type:implementation", "type:bug", "model:sol", "effort:medium"], "type", /exactly one type label \(has type:implementation, type:bug\)/],
    [["model:terra", "effort:high"], "type", /exactly one type label \(has none\)/],
    [["type:implementation", "model:terra", "model:sol", "effort:high"], "model", /exactly one model label \(has model:terra, model:sol\)/],
    [["type:implementation", "model:terra", "effort:low", "effort:high"], "effort", /exactly one effort label \(has effort:low, effort:high\)/],
  ]) {
    const items = clone(projectData.items);
    const good = parseProjectItems({ totalCount: 5, items });
    items[1].labels = labels;
    const parsed = parseProjectItems({ totalCount: 5, items });
    const bad = parsed.workItems.find((item) => item.number === items[1].content.number);
    assert.equal(bad[field], "invalid");
    assert.match(bad.labelProblem, problem);
    assert.equal(bad.evidenceConflict, true);
    assert.equal(parsed.workItems.length, good.workItems.length);
    const rest = (result) => result.workItems.filter((item) => item.number !== bad.number);
    assert.deepEqual(rest(parsed), rest(good));
  }
});

test("a goal with two type labels is reported instead of being counted as a goal", () => {
  const items = clone(projectData.items);
  items[0].labels = [...items[0].labels, "type:bug"];
  const parsed = parseProjectItems({ totalCount: 5, items });
  assert.equal(parsed.goals.length, 0);
  assert.equal(parsed.workItems.find((item) => item.number === items[0].content.number).type, "invalid");
});

test("an issue missing Project Status remains visible and cannot look ready", () => {
  const card = clone(projectData.items[1]);
  delete card.status;
  const row = parseProjectItems({ items: [card], totalCount: 1 }).workItems[0];
  assert.equal(row.status, "Unknown");
  assert.equal(row.evidenceConflict, true);
  card.labels = ["type:implementation", "deepseek-eligible"];
  const calibration = parseProjectItems({ items: [card], totalCount: 1 }).workItems[0];
  assert.equal(calibration.model, "unassigned");
  assert.equal(calibration.effort, "unassigned");
});

test("sorts numbered issues before historical records and titles historical records consistently", () => {
  const historicalZ = {
    title: "Historical — Zeta work",
    status: "Done",
    workstream: "Packaging",
    content: { type: "DraftIssue", title: "Historical — Zeta work" },
  };
  const historicalA = {
    title: "Historical — Alpha work",
    status: "Done",
    workstream: "Packaging",
    content: { type: "DraftIssue", title: "Historical — Alpha work" },
  };
  const parsed = parseProjectItems({
    totalCount: 3,
    items: [historicalZ, projectData.items[1], historicalA],
  });
  const model = buildProgressModel(parsed);
  assert.deepEqual(model.workstreams[0].items.map((item) => item.number), [
    2, "historical-2", "historical-0",
  ]);
});

function programIssue(number, repo, queueOrder, programMilestone, extras = {}) {
  return {
    status: extras.status ?? "Ready",
    labels: ["type:implementation", "model:terra", "effort:high"],
    "Queue Order": queueOrder, "Program Milestone": programMilestone,
    "Milestone Order": extras.milestoneOrder ?? null,
    blockedBy: extras.blockedBy ?? null,
    size: extras.size ?? null,
    content: { type: "Issue", number, title: extras.title ?? `${repo} work ${number}`,
      url: `https://github.com/test/${repo}/issues/${number}` },
  };
}

function programModel(items, projectNumber, projectTitle) {
  return { ...buildProgressModel(parseProjectItems({ totalCount: items.length, items })),
    projectNumber, projectTitle };
}

test("Queue Order accepts positive finite fractional positions without truncation", () => {
  const cases = [
    [15, 15, false],
    [15.5, 15.5, false],
    [{ number: 15.7 }, 15.7, false],
    ["15.9", 15.9, false],
    [0, null, true],
    [-0.5, null, true],
    ["NaN", null, true],
    ["Infinity", null, true],
    ["not a number", null, true],
    [Number.MAX_SAFE_INTEGER + 1, null, true],
  ];
  for (const [raw, expected, invalid] of cases) {
    const item = programIssue(500, "application", raw, "M1");
    const parsed = parseProjectItems({ items: [item] }).workItems[0];
    assert.equal(parsed.queueOrder, expected, `value ${JSON.stringify(raw)}`);
    assert.equal(parsed.queueOrderInvalid, invalid, `value ${JSON.stringify(raw)}`);
  }
});

test("fractional Queue Order sorts numerically and detects duplicate and reversed dependencies", () => {
  const model = programModel([
    programIssue(5, "application", 15, "M1"),
    programIssue(6, "application", 15.5, "M1", { blockedBy: ["https://github.com/test/application/issues/5"] }),
    programIssue(7, "application", 15.7, "M1", { blockedBy: ["https://github.com/test/application/issues/8"] }),
    programIssue(8, "application", 15.9, "M1"),
    programIssue(9, "application", 15.7, "M1"),
    programIssue(10, "application", 16, "M1"),
  ], 2, "VERA Shared");
  const roadmap = buildSharedRoadmap(model);
  assert.deepEqual(roadmap.queue.map((item) => item.queueOrder), [15, 15.5, 15.7, 15.7, 15.9, 16]);
  assert.match(roadmap.warnings.join(" "), /Queue #15\.7 is assigned to both/);
  assert.match(roadmap.warnings.join(" "), /depends on test\/application#8 at #15\.9/);
  assert.doesNotMatch(roadmap.warnings.join(" "), /positive finite number/);
});

test("flags reversed, missing, and duplicate queue positions instead of auto-fixing them", () => {
  const model = programModel([
    programIssue(5, "research", 40, "M1", { blockedBy: [] }),
    programIssue(6, "application", 20, "M2", {
      blockedBy: ["https://github.com/test/research/issues/5", "https://github.com/test/absent/issues/9"],
    }),
    programIssue(7, "application", 20, "M2", { blockedBy: [] }),
  ], 1, "VERA Shared");
  const roadmap = buildSharedRoadmap(model);
  assert.equal(roadmap.queue[0].queueOrder, 20);
  assert.match(roadmap.warnings.join(" "), /Queue #20 is assigned to both/);
  assert.match(roadmap.warnings.join(" "), /depends on test\/research#5 at #40/);
  assert.match(roadmap.warnings.join(" "), /which has no queue position/);
});
test("allows identical issue numbers in distinct repositories and de-duplicates shared-project items", () => {
  const first = programIssue(42, "research", 10, "Research", { blockedBy: [] });
  const second = programIssue(42, "implementation", 20, "Build", { blockedBy: [] });
  const combined = programModel([first, second], 2, "VERA Master");
  assert.equal(combined.totalWork, 2);
  const research = programModel([first], 1, "Research");
  const roadmap = buildSharedRoadmap([research, combined]);
  assert.equal(roadmap.queue.length, 2);
  assert.equal(roadmap.duplicateCount, 1);
});
test("reads native GitHub issue blockedBy data across repositories and reports GraphQL failures", async () => {
  const model = programModel([
    programIssue(3, "research", 10, "Research"),
    programIssue(4, "implementation", 20, "Implementation"),
  ], 2, "Master");
  const queryCalls = [];
  const data = await fetchNativeDependencies("/tmp", [model], {
    queryGraphql: async (query) => {
      queryCalls.push(query);
      return { data: { i0: { issue: { url: "https://github.com/test/research/issues/3", body: "## Dependencies\nNone", blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } },
        i1: { issue: { url: "https://github.com/test/implementation/issues/4", body: "## Dependencies\n- Blocked by test/research#3", blockedBy: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [
          { url: "https://github.com/test/research/issues/3", state: "OPEN" },
        ] } } } } };
    },
  });
  assert.equal(queryCalls.length, 1);
  assert.match(queryCalls[0], /blockedBy\(first:50\)/);
  assert.equal(data.verified.length, 2);
  assert.equal(buildSharedRoadmap([model], data).unverifiedCount, 0);
  assert.equal(buildSharedRoadmap([model], data).warnings.length, 0);
  const failure = await fetchNativeDependencies("/tmp", [model], {
    queryGraphql: async () => { throw new Error("Permissions denied"); },
  });
  assert.equal(failure.verified.length, 0);
  assert.equal(buildSharedRoadmap([model], failure).unverifiedCount, 2);
  assert.match(failure.errors.join(" "), /source unavailable/);
});
test("preserves sizes when an issue is tracked by both GitHub Projects", () => {
  const research = programModel([
    programIssue(14, "research", null, "Discovery", { size: "XL", blockedBy: [] }),
  ], 1, "Research");
  const master = programModel([
    programIssue(14, "research", 10, "Discovery", { blockedBy: [] }),
  ], 2, "Master");
  const roadmap = buildSharedRoadmap([research, master]);
  assert.equal(roadmap.queue.length, 1);
  assert.equal(roadmap.queue[0].size, "XL");

  const conflict = programModel([
    programIssue(14, "research", 10, "Discovery", { size: "S", blockedBy: [] }),
  ], 2, "Master");
  assert.match(buildSharedRoadmap([research, conflict]).warnings.join(" "), /Conflicting Size/);
});

test("canonical dependencies are checked even without native relationships and closed unqueued issues resolve", async () => {
  const model = programModel([programIssue(401, "vera-script-to-timeline", 13, "Operations")], 2, "Master");
  const source = {
    url: model.workItems[0].url,
    body: "## Dependencies\n- Blocked by #348",
    blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] },
  };
  const snapshot = await fetchNativeDependencies("/tmp", [model], {
    queryGraphql: async (query) => query.includes("VeraCanonicalDependencyStates")
      ? { data: { d0: { issue: { url: "https://github.com/test/vera-script-to-timeline/issues/348", state: "CLOSED" } } } }
      : { data: { i0: { issue: source } } },
  });
  const row = buildSharedRoadmap(model, snapshot).queue[0];
  assert.equal(row.dependenciesVerified, true);
  assert.equal(row.dependencies.length, 1);
  assert.equal(row.dependencies[0].isOpen, false);
  assert.equal(row.dependencies[0].invalid, false);
  source.body = "No canonical dependency section";
  const missing = await fetchNativeDependencies("/tmp", [model], {
    queryGraphql: async () => ({ data: { i0: { issue: source } } }),
  });
  assert.equal(buildSharedRoadmap(model, missing).queue[0].dependenciesVerified, false);
  const failed = await fetchNativeDependencies("/tmp", [model], {
    queryGraphql: async () => { throw new Error("/Users/private/ledger api-key=secret"); },
  });
  assert.doesNotMatch(JSON.stringify(failed), /private|ledger|secret/);
});

test("contradictory project status and duplicate ranks fail closed per row", () => {
  const first = programModel([programIssue(1, "research", 1, "M1", { blockedBy: [] })], 1, "Research");
  const second = programModel([programIssue(1, "research", 1, "M1", { status: "Done", blockedBy: [] })], 2, "Master");
  assert.equal(buildSharedRoadmap([first, second]).queue[0].evidenceConflict, true);
  const duplicate = programModel([programIssue(2, "research", 1, "M1", { blockedBy: [] })], 2, "Master");
  assert.ok(buildSharedRoadmap([first, duplicate]).queue.every((row) => row.evidenceConflict));
});

test("closed unqueued dependencies do not block, while open unqueued dependencies do", () => {
  const dependency = programIssue(348, "research", null, "Operations", { status: "Done" });
  const work = programIssue(401, "application", 13, "Operations", { blockedBy: [
    { url: dependency.content.url, state: "CLOSED" },
  ] });
  const model = programModel([dependency, work], 2, "Master");
  const closed = buildSharedRoadmap(model).queue[0].dependencies[0];
  assert.equal(closed.isOpen, false);
  assert.equal(closed.invalid, false);
  model.workItems.find((item) => item.number === 348).status = "Ready";
  const contradictory = buildSharedRoadmap(model).queue[0].dependencies[0];
  assert.equal(contradictory.isOpen, true);
  assert.equal(contradictory.invalid, true);
});


test("loads a complete Project with more than 500 cards through the CLI", async () => {
  const items = Array.from({ length: 506 }, (_, index) => {
    const card = clone(projectData.items[1]);
    card.content.number = index + 1;
    card.content.url = `https://github.com/example/roadmap/issues/${index + 1}`;
    return card;
  });
  const projectConfig = { owner: "example", projectNumber: 2, projectTitle: "Fixture" };
  const read = async (command, args) => {
    assert.equal(command, "gh");
    assert.deepEqual(args.slice(0, 5), ["project", "item-list", "2", "--owner", "example"]);
    const limit = Number(args[args.indexOf("--limit") + 1]);
    return { stdout: JSON.stringify({ totalCount: items.length, items: items.slice(0, limit) }) };
  };
  const result = await loadProgressModel("/fixture", { projectConfig, codeStats: {}, execFile: read });
  assert.equal(result.workItems.length, 506);
  await assert.rejects(loadProgressModel("/fixture", {
    projectConfig, codeStats: {},
    execFile: async () => ({ stdout: JSON.stringify({ totalCount: 506, items: items.slice(0, 500) }) }),
  }), /received 500 of 506 items/);
});

const restItem = (number, extra = {}) => ({
  id: number, node_id: `PVTI_${number}`, content_type: "Issue",
  content: {
    number, title: `Issue ${number}`, body: "Body", html_url: `https://github.com/example/roadmap/issues/${number}`,
    repository_url: "https://api.github.com/repos/example/roadmap", labels: ["type:implementation", "model:terra", "effort:high"],
  },
  fields: [
    { id: 1, name: "Status", data_type: "single_select", value: { name: { raw: "Ready", html: "Ready" } } },
    { id: 2, name: "Queue Order", data_type: "number", value: 15.5 },
    { id: 3, name: "Program Milestone", data_type: "text", value: { raw: "M1", html: "M1" } },
    { id: 4, name: "Priority", data_type: "single_select", value: null },
  ],
  ...extra,
});

test("reads Project items through REST with the same shape and result as the GraphQL CLI", async () => {
  const calls = [];
  const exec = async (command, args) => {
    calls.push(args.join(" "));
    assert.equal(command, "gh");
    assert.equal(args[0], "api");
    if (args[1].includes("/fields")) return { stdout: JSON.stringify([[{ id: 1, name: "Status" }, { id: 2, name: "Queue Order" }, { id: 3, name: "Program Milestone" }, { id: 9, name: "Title" }]]) };
    assert.match(args[1], /fields=1,2,3(&|$)/);
    return { stdout: JSON.stringify([[restItem(1), restItem(2)], [restItem(3), { id: 99, node_id: "PVTI_d", content_type: "DraftIssue", content: { id: 7, title: "Historical — X", body: "b" }, fields: [{ id: 1, name: "Status", data_type: "single_select", value: { name: { raw: "Done" } } }] }]]) };
  };
  const document = await fetchProjectItemsRest({ owner: "example", projectNumber: 2 }, "/fixture", exec);
  assert.equal(calls.every((call) => !call.includes("graphql") && !call.includes("project item-list")), true);
  assert.equal(document.totalCount, 4);
  assert.deepEqual(document.items[0].labels, ["type:implementation", "model:terra", "effort:high"]);
  assert.equal(document.items[0].status, "Ready");
  assert.equal(document.items[0]["queue Order"], 15.5);
  assert.equal(document.items[0].content.repository, "example/roadmap");
  const parsed = parseProjectItems(document);
  assert.equal(parsed.workItems.length, 4);
  assert.equal(parsed.workItems[0].queueOrder, 15.5);
  assert.equal(parsed.workItems[0].programMilestone, "M1");
  assert.equal(parsed.workItems.find((item) => item.type === "historical").status, "Done");
});

test("loadProgressModel prefers REST and falls back to the CLI when REST fails", async () => {
  const projectConfig = { owner: "example", projectNumber: 2, projectTitle: "Fixture" };
  const good = async (command, args) => ({ stdout: JSON.stringify(args[1].includes("/fields") ? [[{ id: 1, name: "Status" }]] : [[restItem(1)]]) });
  const viaRest = await loadProgressModel("/fixture", { projectConfig, codeStats: {}, restExec: good });
  assert.equal(viaRest.workItems.length, 1);
  const bad = async () => { throw new Error("REST unavailable"); };
  const cli = async (command, args) => {
    assert.deepEqual(args.slice(0, 3), ["project", "item-list", "2"]);
    return { stdout: JSON.stringify({ totalCount: 1, items: [projectData.items[1]] }) };
  };
  const fellBack = await loadProgressModel("/fixture", { projectConfig, codeStats: {}, restExec: bad, execFile: cli });
  assert.equal(fellBack.workItems.length, 1);
});

test("REST selects and converts normalized custom field names with CLI parity", async () => {
  const fields = [
    { id: 1, name: "sTaTus", data_type: "single_select", value: { name: { raw: "Ready" } } },
    { id: 2, name: "Queue order", data_type: "number", value: 7 },
    { id: 3, name: "program-milestone", data_type: "text", value: { raw: "M1" } },
    { id: 4, name: "PRIORITY", data_type: "single_select", value: { name: { raw: "P1" } } },
    { id: 9, name: "Unrelated", data_type: "text", value: { raw: "ignored" } },
  ];
  const exec = async (command, args) => {
    assert.equal(command, "gh");
    assert.equal(args[0], "api");
    assert.deepEqual(args.slice(2), ["--paginate", "--slurp"]);
    if (args[1].includes("/fields?")) return { stdout: JSON.stringify([fields.slice(0, 2), fields.slice(2)]) };
    assert.equal(args[1], "users/example/projectsV2/2/items?per_page=100&fields=1,4,2,3");
    return { stdout: JSON.stringify([[restItem(1, { fields })]]) };
  };
  const rest = await fetchProjectItemsRest({ owner: "example", projectNumber: 2 }, "/fixture", exec);
  const cli = { items: [{
    status: "Ready", priority: "P1", "queue Order": 7, "program Milestone": "M1",
    labels: restItem(1).content.labels,
    content: { type: "Issue", number: 1, title: "Issue 1", body: "Body", url: restItem(1).content.html_url },
  }], totalCount: 1 };
  assert.equal(rest.items[0].unrelated, undefined);
  assert.deepEqual(parseProjectItems(rest), parseProjectItems(cli));
  assert.equal(parseProjectItems(rest).workItems[0].queueOrder, 7);
});

test("REST historical draft identity matches CLI content node ID, not database or item ID", async () => {
  const draft = {
    id: 99, node_id: "PVTI_d", content_type: "DraftIssue",
    content: { id: 7, node_id: "DI_d", title: "Historical — X", body: "b" },
    fields: [{ id: 1, name: "Status", data_type: "single_select", value: { name: { raw: "Done" } } }],
  };
  const exec = async (_command, args) => ({ stdout: JSON.stringify(args[1].includes("/fields?")
    ? [[{ id: 1, name: "Status" }]] : [[draft]]) });
  const rest = await fetchProjectItemsRest({ owner: "example", projectNumber: 2 }, "/fixture", exec);
  const cli = { totalCount: 1, items: [{
    id: "PVTI_d", title: "Historical — X", status: "Done",
    content: { type: "DraftIssue", id: "DI_d", title: "Historical — X", body: "b" },
  }] };
  assert.deepEqual(parseProjectItems(rest), parseProjectItems(cli));
  assert.equal(parseProjectItems(rest).workItems[0].number, "historical-DI_d");
});

test("invalid successful REST response falls back exactly once; invalid CLI still rejects", async () => {
  const projectConfig = { owner: "example", projectNumber: 2, projectTitle: "Fixture" };
  const malformed = restItem(1);
  delete malformed.content.html_url;
  const restCalls = [];
  const cliCalls = [];
  const restExec = async (_command, args) => {
    restCalls.push(args);
    return { stdout: JSON.stringify(args[1].includes("/fields?") ? [[{ id: 1, name: "Status" }]] : [[malformed]]) };
  };
  const cliData = { totalCount: 1, items: [projectData.items[1]] };
  const execFile = async (_command, args) => {
    cliCalls.push(args);
    return { stdout: JSON.stringify(cliData) };
  };
  const options = { projectConfig, codeStats: {}, restExec, execFile };
  const result = await loadProgressModel("/fixture", options);
  assert.equal(result.workItems[0].number, 2);
  assert.equal(restCalls.length, 2);
  assert.equal(cliCalls.length, 1);
  assert.deepEqual(cliCalls[0].slice(0, 5), ["project", "item-list", "2", "--owner", "example"]);
  const invalidCli = clone(cliData);
  delete invalidCli.items[0].content.url;
  let invalidCliCalls = 0;
  await assert.rejects(loadProgressModel("/fixture", {
    ...options, execFile: async () => {
      invalidCliCalls += 1;
      return { stdout: JSON.stringify(invalidCli) };
    },
  }), /missing its number, title, or URL/);
  assert.equal(invalidCliCalls, 1);
  await assert.rejects(loadProgressModel("/fixture", { ...options, projectData: invalidCli }),
    /missing its number, title, or URL/);
  assert.equal(restCalls.length, 4);
  assert.equal(cliCalls.length, 1);
});

test("REST issue identity is validated inside the fallback boundary with a single CLI fallback", async () => {
  const projectConfig = { owner: "example", projectNumber: 2, projectTitle: "Fixture" };
  const cases = {
    "empty issue URL": (item) => { item.content.html_url = ""; },
    "pull request URL": (item) => { item.content.html_url = "https://github.com/example/roadmap/pull/1"; },
    "mismatched issue number": (item) => { item.content.html_url = "https://github.com/example/roadmap/issues/2"; },
  };
  for (const [name, corrupt] of Object.entries(cases)) {
    const bad = restItem(1);
    corrupt(bad);
    let restCalls = 0;
    let cliCalls = 0;
    const restExec = async (_command, args) => {
      restCalls += 1;
      return { stdout: JSON.stringify(args[1].includes("/fields?") ? [[{ id: 1, name: "Status" }]] : [[bad]]) };
    };
    const execFile = async () => {
      cliCalls += 1;
      return { stdout: JSON.stringify({ totalCount: 1, items: [projectData.items[1]] }) };
    };
    const result = await loadProgressModel("/fixture", { projectConfig, codeStats: {}, restExec, execFile });
    assert.equal(restCalls, 2, name);
    assert.equal(cliCalls, 1, name);
    assert.equal(result.workItems.length, 1, name);
    assert.equal(result.workItems[0].number, 2, name);
  }
});

test("valid REST skips CLI and explicit GraphQL override skips all REST calls", async (t) => {
  const oldTransport = process.env.VERA_PROJECT_ITEMS_TRANSPORT;
  t.after(() => {
    if (oldTransport === undefined) delete process.env.VERA_PROJECT_ITEMS_TRANSPORT;
    else process.env.VERA_PROJECT_ITEMS_TRANSPORT = oldTransport;
  });
  delete process.env.VERA_PROJECT_ITEMS_TRANSPORT;
  const projectConfig = { owner: "example", projectNumber: 2, projectTitle: "Fixture" };
  let restCalls = 0;
  let cliCalls = 0;
  const restExec = async (_command, args) => {
    restCalls += 1;
    return { stdout: JSON.stringify(args[1].includes("/fields?") ? [[{ id: 1, name: "Status" }]] : [[restItem(1)]]) };
  };
  const execFile = async (_command, args) => {
    cliCalls += 1;
    assert.deepEqual(args.slice(0, 3), ["project", "item-list", "2"]);
    return { stdout: JSON.stringify({ totalCount: 1, items: [projectData.items[1]] }) };
  };
  const options = { projectConfig, codeStats: {}, restExec, execFile };
  assert.equal((await loadProgressModel("/fixture", options)).workItems[0].number, 1);
  assert.equal(restCalls, 2);
  assert.equal(cliCalls, 0);
  process.env.VERA_PROJECT_ITEMS_TRANSPORT = "graphql";
  assert.equal((await loadProgressModel("/fixture", options)).workItems[0].number, 2);
  assert.equal(restCalls, 2);
  assert.equal(cliCalls, 1);
});

test("reads shared blocker states once per batch instead of once per issue", async () => {
  const issues = Array.from({ length: 6 }, (_, index) => ({
    number: index + 1, title: `Issue ${index + 1}`, url: `https://github.com/example/roadmap/issues/${index + 1}`,
    status: "Blocked", labels: ["type:implementation", "model:terra", "effort:high"], "queue Order": index + 1,
    content: {
      type: "Issue", number: index + 1, title: `Issue ${index + 1}`, url: `https://github.com/example/roadmap/issues/${index + 1}`,
      body: "## Dependencies\n\n- Blocked by #100\n- Blocked by #101\n",
    },
  }));
  const model = buildProgressModel(parseProjectItems({ totalCount: issues.length, items: issues }));
  let stateQueries = 0;
  const queryGraphql = async (query) => {
    if (query.includes("VeraQueueDependencies")) {
      const data = {};
      issues.forEach((issue, index) => {
        data[`i${index}`] = { issue: { url: issue.url, body: issue.content.body, blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } };
      });
      return { data };
    }
    stateQueries += 1;
    const data = {};
    for (const match of query.matchAll(/(d\d+): repository\(owner:"example",name:"roadmap"\) \{ issue\(number:(\d+)\)/g)) {
      data[match[1]] = { issue: { url: `https://github.com/example/roadmap/issues/${match[2]}`, state: match[2] === "100" ? "CLOSED" : "OPEN" } };
    }
    return { data };
  };
  const result = await fetchNativeDependencies("/tmp", [model], { queryGraphql });
  assert.equal(stateQueries, 1);
  assert.equal(result.errors.length, 0);
  assert.equal(result.verified.length, 6);
  assert.equal(Object.keys(result.dependencies).length, 6);
  assert.deepEqual(Object.values(result.dependencies)[0].map((node) => node.state).sort(), ["CLOSED", "OPEN"]);
});

test("per-issue body-only blocker bound survives shared state prefetch", async () => {
  const base = "https://github.com/example/roadmap/issues/";
  const issues = [51, 50, 1].map((count, index) => ({
    status: "Ready", labels: ["type:implementation"], "queue Order": index + 1,
    content: { type: "Issue", number: index + 1, title: `Issue ${index + 1}`,
      url: base + (index + 1), body: "## Dependencies\n" + Array.from({ length: count },
        (_, i) => `- Blocked by #${100 + i}`).join("\n") },
  }));
  const model = buildProgressModel(parseProjectItems({ items: issues }));
  const loaded = [];
  const result = await fetchNativeDependencies("/fixture", [model], { queryGraphql: async (query) => {
    if (query.includes("VeraQueueDependencies")) return { data: Object.fromEntries(issues.map(({ content }, i) =>
      [`i${i}`, { issue: { ...content, blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } }])) };
    const entries = [...query.matchAll(/(d\d+): repository\(owner:"example",name:"roadmap"\) \{ issue\(number:(\d+)\)/g)];
    loaded.push(...entries.map((match) => Number(match[2])));
    return { data: Object.fromEntries(entries.map((match) =>
      [match[1], { issue: { url: base + match[2], state: "CLOSED" } }])) };
  } });
  assert.deepEqual(result.verified, [base + 2, base + 3]);
  assert.equal(result.dependencies[base + 1], undefined);
  assert.equal(result.dependencies[base + 2].length, 50);
  assert.deepEqual(result.dependencies[base + 3], [{ url: base + 100, state: "CLOSED" }]);
  assert.deepEqual(result.errors, ["Canonical dependency list exceeds the bounded read for example/roadmap#1."]);
  assert.equal(new Set(loaded).size, loaded.length, "shared states are not reread");
  assert.ok(loaded.includes(100) && loaded.includes(149));
  assert.equal(loaded.length, 50, "overbound-only state must not be prefetched");
  assert.ok(!loaded.includes(150));
});

test("a changed Project declaration cannot be verified against a stale GraphQL body", async () => {
  const model = programModel([programIssue(401, "vera-script-to-timeline", 13, "Operations")], 2, "Master");
  model.workItems[0].body = "## Dependencies\n- Blocked by #348";
  const source = { url: model.workItems[0].url, body: "## Dependencies\nNone",
    blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } };
  const result = await fetchNativeDependencies("/fixture", [model], {
    queryGraphql: async () => ({ data: { i0: { issue: source } } }),
  });
  assert.deepEqual(result.verified, []);
  assert.deepEqual(result.dependencies, {});
  assert.match(result.errors.join(), /Canonical dependency declaration changed/);
});

test("a failed blocker state lookup is isolated to its row and later healthy rows still verify", async () => {
  const repoUrl = "https://github.com/example/roadmap/issues/";
  const bodies = ["## Dependencies\n- Blocked by #98", "## Dependencies\nNone", "## Dependencies\n- Blocked by #99"];
  const issues = bodies.map((body, index) => ({
    status: "Ready", labels: ["type:implementation"], "queue Order": index + 1,
    content: { type: "Issue", number: index + 1, title: `Issue ${index + 1}`, url: repoUrl + (index + 1), body },
  }));
  const model = buildProgressModel(parseProjectItems({ items: issues }));
  const queryGraphql = async (query) => {
    if (query.includes("VeraQueueDependencies")) {
      return { data: Object.fromEntries(issues.map(({ content }, i) => [`i${i}`, { issue: { url: content.url, body: content.body,
        blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } }])) };
    }
    const data = {};
    for (const match of query.matchAll(/(d\d+): repository\(owner:"example",name:"roadmap"\) \{ issue\(number:(\d+)\)/g)) {
      // #98 was deleted: GitHub answers with a null issue.
      data[match[1]] = match[2] === "98" ? { issue: null } : { issue: { url: repoUrl + match[2], state: "CLOSED" } };
    }
    return { data };
  };
  const result = await fetchNativeDependencies("/fixture", [model], { queryGraphql });
  assert.deepEqual(result.verified, [repoUrl + 2, repoUrl + 3]);
  assert.equal(result.dependencies[repoUrl + 1], undefined);
  assert.deepEqual(result.dependencies[repoUrl + 2], []);
  assert.deepEqual(result.dependencies[repoUrl + 3], [{ url: repoUrl + 99, state: "CLOSED" }]);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /example\/roadmap#1\b/);
  assert.doesNotMatch(result.errors[0], /3 queued issues/);
});

test("copies of an issue on two Projects with different dependency declarations stay unverified", () => {
  const issue = (body) => ({
    status: "Ready", labels: ["type:implementation"], "queue Order": 1,
    content: { type: "Issue", number: 1, title: "Issue 1", url: "https://github.com/example/roadmap/issues/1", body },
  });
  const copy = (body) => buildProgressModel(parseProjectItems({ items: [issue(body)] }));
  const snapshot = { dependencies: { "https://github.com/example/roadmap/issues/1": [] },
    verified: ["https://github.com/example/roadmap/issues/1"], errors: [] };
  const agree = buildSharedRoadmap([copy("## Dependencies\nNone"), copy("Prose\n## Dependencies\nNone")], snapshot);
  assert.equal(agree.queue[0].dependenciesVerified, true);
  assert.equal(agree.unverifiedCount, 0);
  const conflict = buildSharedRoadmap([copy("## Dependencies\nNone"), copy("## Dependencies\n- Blocked by #99")], snapshot);
  assert.equal(conflict.queue[0].dependenciesVerified, false);
  assert.equal(conflict.unverifiedCount, 1);
  assert.ok(conflict.warnings.some((warning) => /dependency declarations/i.test(warning)));
  const invalidSecond = buildSharedRoadmap([copy("## Dependencies\nNone"), copy("no heading")], snapshot);
  assert.equal(invalidSecond.queue[0].dependenciesVerified, false);
});

test("fetchNativeDependencies does not verify an issue whose Project copies disagree", async () => {
  const url = "https://github.com/example/roadmap/issues/1";
  const copy = (body) => buildProgressModel(parseProjectItems({ items: [{
    status: "Ready", labels: ["type:implementation"], "queue Order": 1,
    content: { type: "Issue", number: 1, title: "Issue 1", url, body },
  }] }));
  const result = await fetchNativeDependencies("/fixture", [copy("## Dependencies\nNone"), copy("## Dependencies\n- Blocked by #99")], {
    queryGraphql: async () => ({ data: { i0: { issue: { url, body: "## Dependencies\nNone",
      blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } } } }),
  });
  assert.deepEqual(result.verified, []);
  assert.match(result.errors.join(), /declaration.*example\/roadmap#1|example\/roadmap#1.*declaration/i);
});

test("dependency reads batch 50 issues per GraphQL call and retry a rate-limited call", async () => {
  const issues = Array.from({ length: 120 }, (_, index) => ({
    status: "Ready", labels: ["type:implementation"], "queue Order": index + 1,
    content: { type: "Issue", number: index + 1, title: `Issue ${index + 1}`,
      url: `https://github.com/example/roadmap/issues/${index + 1}`, body: "## Dependencies\nNone" },
  }));
  const model = buildProgressModel(parseProjectItems({ totalCount: issues.length, items: issues }));
  let calls = 0;
  const slept = [];
  const queryGraphql = async (query) => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("Command failed"), { stderr: "gh: API rate limit already exceeded for user ID 1." });
    const data = {};
    for (const match of query.matchAll(/(i\d+): repository\(owner:"example",name:"roadmap"\) \{ issue\(number:(\d+)\)/g)) {
      data[match[1]] = { issue: { url: `https://github.com/example/roadmap/issues/${match[2]}`, body: "## Dependencies\nNone",
        blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } };
    }
    return { data };
  };
  const graphqlLimit = createGraphqlLimiter({ sleep: async (ms) => { slept.push(ms); } });
  const result = await fetchNativeDependencies("/fixture", [model], { queryGraphql, graphqlLimit });
  assert.equal(calls, 4); // 3 batches (was 8 at 15 per batch) plus one retry
  assert.deepEqual(slept, [2_000]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.verified.length, 120);
});

test("an error on one issue leaves only that row unverified, and an exhausted rate limit stops the pass", async () => {
  const issues = Array.from({ length: 60 }, (_, index) => ({
    status: "Ready", labels: ["type:implementation"], "queue Order": index + 1,
    content: { type: "Issue", number: index + 1, title: `Issue ${index + 1}`,
      url: `https://github.com/example/roadmap/issues/${index + 1}`, body: "## Dependencies\nNone" },
  }));
  const model = buildProgressModel(parseProjectItems({ totalCount: issues.length, items: issues }));
  const answer = (query) => {
    const data = {};
    for (const match of query.matchAll(/(i\d+): repository\(owner:"example",name:"roadmap"\) \{ issue\(number:(\d+)\)/g)) {
      data[match[1]] = match[2] === "3" ? null : { issue: { url: `https://github.com/example/roadmap/issues/${match[2]}`,
        body: "## Dependencies\nNone", blockedBy: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } };
    }
    return data.i2 === null ? { data, errors: [{ type: "NOT_FOUND", path: ["i2", "issue"], message: "Could not resolve" }] } : { data };
  };
  const partial = await fetchNativeDependencies("/fixture", [model], {
    queryGraphql: async (query) => answer(query), graphqlLimit: createGraphqlLimiter({ sleep: async () => {} }) });
  assert.equal(partial.verified.length, 59);
  assert.deepEqual(partial.errors, ["Dependency list incomplete for example/roadmap#3."]);

  let calls = 0;
  const limited = await fetchNativeDependencies("/fixture", [model], {
    queryGraphql: async () => { calls += 1; throw Object.assign(new Error("Command failed"), { stderr: "API rate limit exceeded" }); },
    graphqlLimit: createGraphqlLimiter({ sleep: async () => {} }) });
  assert.equal(calls, 5); // first batch: 1 call + 4 retries; the second batch is not attempted
  assert.equal(limited.verified.length, 0);
  assert.equal(limited.errors.length, 2);
});
