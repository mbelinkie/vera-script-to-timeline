import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createAuthoringHandler } from "../src/authoring.js";
import { createProblemReportsReadiness, problemReportsFromEnvironment, type ProblemReportConfig } from "../src/problem-reports.js";
import { serveQaFromEnvironment } from "../src/serve.js";
import { accountFixture } from "./account-fixture.js";

const HOUR_MS = 60 * 60 * 1000;

interface FiledIssue { title: string; body: string; labels: string[] }

/** Stands in for GitHub's create-issue call; nothing leaves the machine. */
function fakeGitHub() {
  const fake = {
    status: 201 as number | "unreachable" | "reply lost" | "reply lost before issue visible",
    listingStatus: 200,
    listings: [] as string[],
    clock: Date.parse("2026-12-09T12:00:00Z"),
    issues: [] as FiledIssue[],
    delayed: [] as FiledIssue[],
    requests: [] as { url: string; authorization: string | null }[],
    config: {} as ProblemReportConfig,
  };
  fake.config = {
    token: "fake-intake-token",
    repository: "example/intake",
    now: () => fake.clock,
    fetch: (input, init) => {
      if (init?.method === "GET") {
        const page = Number(new URL(input as string).searchParams.get("page"));
        fake.listings.push(input as string);
        return Promise.resolve(Response.json(fake.issues.slice((page - 1) * 100, page * 100), { status: fake.listingStatus }));
      }
      fake.requests.push({ url: input as string, authorization: new Headers(init?.headers).get("authorization") });
      if (fake.status === "unreachable") return Promise.reject(new Error("unreachable"));
      if (fake.status === "reply lost before issue visible") {
        fake.delayed.push(JSON.parse(init?.body as string) as FiledIssue);
        return Promise.reject(new Error("reply lost"));
      }
      if (fake.status === 201 || fake.status === "reply lost") fake.issues.push(JSON.parse(init?.body as string) as FiledIssue);
      if (fake.status === "reply lost") return Promise.reject(new Error("reply lost"));
      return Promise.resolve(new Response("{}", { status: fake.status }));
    },
  };
  return fake;
}

async function reportFixture() {
  const github = fakeGitHub();
  const h = await accountFixture(false, undefined, undefined, undefined, github.config);
  const send = (who: string, fields: object = {}, headers: Record<string, string> = {}) =>
    h.request("/api/problem-reports", who, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        projectId: h.projectId,
        description: "The timeline froze\nI had just added a row.",
        context: { mode: "authoring", page: "/next", appVersion: "abc123" },
        ...fields,
      }),
    });
  return { h, github, send };
}

it("reports readiness from verified issue listing access without creating an issue", async () => {
  const github = fakeGitHub();
  expect(await createProblemReportsReadiness()()).toBe(false);
  github.listingStatus = 403;
  expect(await createProblemReportsReadiness(github.config)()).toBe(false);
  github.listingStatus = 200;
  expect(await createProblemReportsReadiness(github.config)()).toBe(true);
  expect(github.listings).toHaveLength(2);
  expect(github.requests).toEqual([]);
});

it("finds a report after GitHub loses the reply, and never reposts it when the lookup fails", async () => {
  const { h, github, send } = await reportFixture();
  try {
    const fields = { submissionId: randomUUID() };
    // Even a report behind a full page is found by its marker.
    github.issues.push(...Array.from({ length: 100 }, () => ({ title: "Other report", body: "", labels: [] })));
    github.status = "reply lost";
    expect((await send("owner", fields)).status).toBe(502);
    github.listingStatus = 503;
    expect((await send("owner", fields)).status).toBe(502);
    github.listingStatus = 200;
    github.status = 201;
    const sent = await send("owner", fields);
    expect(sent.status).toBe(201);
    expect(await sent.json()).toEqual({ status: "sent" });
    expect((await send("owner", fields)).status).toBe(201);
    expect(github.requests).toHaveLength(1);
    expect(github.issues).toHaveLength(101);
    expect(github.listings.at(-1)).toContain("page=2");

    // Another member or a new submission of the same text can still file their own report.
    expect((await send("editor", fields)).status).toBe(201);
    expect((await send("owner", { submissionId: randomUUID() })).status).toBe(201);
    expect(github.issues).toHaveLength(103);
  } finally { await h.stop(); }
}, 90_000);

it("only looks up a disconnected create while GitHub can still file it", async () => {
  const { h, github, send } = await reportFixture();
  try {
    const fields = { submissionId: randomUUID() };
    github.status = "reply lost before issue visible";
    expect((await send("owner", fields)).status).toBe(502);
    expect(github.delayed).toHaveLength(1);
    github.status = 201;
    expect((await send("owner", fields)).status).toBe(502);
    github.clock += 9_999;
    expect((await send("owner", fields)).status).toBe(502);
    expect(github.listings).toHaveLength(3);
    expect(github.requests).toHaveLength(1);
    expect(github.issues).toHaveLength(0);
    github.issues.push(...github.delayed);
    github.clock += 1;
    expect((await send("owner", fields)).status).toBe(201);
    expect(github.requests).toHaveLength(1);
    expect(github.issues).toHaveLength(1);
  } finally { await h.stop(); }
}, 90_000);

it.each([500, 502, 503, "unreachable"] as const)(
  "files once when an ambiguous create (%s) never filed an issue",
  async (failure) => {
    const { h, github, send } = await reportFixture();
    try {
      const fields = { submissionId: randomUUID() };
      github.status = failure;
      expect((await send("owner", fields)).status).toBe(502);
      expect(github.issues).toHaveLength(0);

      github.clock += 10_000;
      github.status = 201;
      github.listingStatus = 503;
      expect((await send("owner", fields)).status).toBe(502);
      expect(github.requests).toHaveLength(1);

      github.listingStatus = 200;
      const retries = await Promise.all([send("owner", fields), send("owner", fields)]);
      expect(retries.map(response => response.status)).toEqual([201, 201]);
      expect(github.requests).toHaveLength(2);
      expect(github.issues).toHaveLength(1);
    } finally { await h.stop(); }
  },
  90_000,
);

it("files once after GitHub refuses the first create and retries overlap", async () => {
  const { h, github, send } = await reportFixture();
  try {
    const fields = { submissionId: randomUUID() };
    github.status = 429;
    expect((await send("owner", fields)).status).toBe(502);
    expect(github.issues).toHaveLength(0);
    github.status = 201;
    const retries = await Promise.all([send("owner", fields), send("owner", fields)]);
    expect(retries.map(response => response.status)).toEqual([201, 201]);
    expect(github.requests).toHaveLength(2);
    expect(github.issues).toHaveLength(1);
  } finally { await h.stop(); }
}, 90_000);

it("files a member's report with server-owned context and refuses everyone else", async () => {
  const { h, github, send } = await reportFixture();
  try {
    const sent = await send("viewer", { role: "producer", reporterId: h.actors.owner!.principalId });
    expect(sent.status).toBe(201);
    expect(await sent.json()).toEqual({ status: "sent" });
    expect(github.requests).toEqual([{
      url: "https://api.github.com/repos/example/intake/issues",
      authorization: "Bearer fake-intake-token",
    }]);
    expect(github.issues).toEqual([{
      title: "The timeline froze",
      labels: ["source:in-app-report", "mode:authoring"],
      body: [
        "```text",
        "The timeline froze",
        "I had just added a row.",
        "```",
        "",
        "---",
        "```text",
        "mode: authoring",
        "page: /next",
        "app version: abc123",
        "role: viewer",
        `project ID: ${h.projectId}`,
        `reporter account ID: ${h.actors.viewer!.principalId}`,
        "```",
      ].join("\n"),
    }]);

    // A long first line is cut to an 80-character title; Research reports are labelled as such.
    expect((await send("editor", { description: "x".repeat(5000),
      context: { mode: "research", page: "/library\n```", appVersion: "1" } })).status).toBe(201);
    expect(github.issues[1]!.title).toBe(`${"x".repeat(79)}…`);
    expect(github.issues[1]!.labels).toEqual(["source:in-app-report", "mode:research"]);
    expect(github.issues[1]!.body).toContain("\npage: /library ```\n");

    // Typed HTML stays inside the description's fence, above the server's context block.
    expect((await send("editor", { description: "Crash <!--" })).status).toBe(201);
    expect(github.issues[2]!.body).toMatch(/^```text\nCrash <!--\n```\n\n---\n```text\n/u);
    expect(github.issues[2]!.body).toContain("\nrole: editor\n");

    expect((await send("outsider")).status).toBe(403);
    expect((await send("owner", {}, { cookie: "forged" })).status).toBe(401);
    expect((await send("owner", {}, { "x-vera-csrf": "forged" })).status).toBe(403);
    expect((await send("owner", {}, { origin: "https://evil.test" })).status).toBe(403);
    expect((await fetch(`${h.origin}/v1/problem-reports`, { method: "POST", body: "{}" })).status).toBe(401);
    for (const invalid of [
      { description: "  \n " },
      { description: "x".repeat(5001) },
      { projectId: undefined },
      { context: { mode: "admin", page: "/next", appVersion: "1" } },
      { context: { mode: "authoring", page: "/".repeat(501), appVersion: "1" } },
    ]) {
      expect((await send("owner", invalid)).status).toBe(400);
    }
    expect(github.requests).toHaveLength(3);
  } finally { await h.stop(); }
}, 90_000);

it("lets a current Researcher report from Research with server-owned context (#1411)", async () => {
  const { h, github, send } = await reportFixture();
  try {
    const context = { mode: "research", page: "/library", appVersion: "1" };
    expect((await send("researcher", { context })).status).toBe(403);
    expect(github.requests).toHaveLength(0);

    await h.addResearcher();
    const sent = await send("researcher", { context });
    expect(sent.status).toBe(201);
    expect(await sent.json()).toEqual({ status: "sent" });
    expect(github.issues).toEqual([{
      title: "The timeline froze",
      labels: ["source:in-app-report", "mode:research"],
      body: [
        "```text",
        "The timeline froze",
        "I had just added a row.",
        "```",
        "",
        "---",
        "```text",
        "mode: research",
        "page: /library",
        "app version: 1",
        "role: researcher",
        `project ID: ${h.projectId}`,
        `reporter account ID: ${h.actors.researcher!.principalId}`,
        "```",
      ].join("\n"),
    }]);
    expect((await send("outsider", { context })).status).toBe(403);
    expect(github.requests).toHaveLength(1);
  } finally { await h.stop(); }
}, 90_000);

it("says so when a report cannot be filed, and limits how many can be", async () => {
  const { h, github, send } = await reportFixture();
  try {
    delete github.config.token;
    const unconfigured = await send("owner");
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toMatchObject({ error: "problem_reports_unavailable" });
    expect(github.requests).toHaveLength(0);
    github.config.token = "fake-intake-token";

    for (const status of [401, 403, 404, 422, 500] as const) {
      github.status = status;
      const failed = await send("owner");
      expect(failed.status).toBe(502);
      expect(await failed.json()).toMatchObject({ error: "problem_report_not_sent" });
    }
    // With no answer at all GitHub may still have filed it, so that attempt counts. The refusals above do not.
    github.status = "unreachable";
    expect((await send("owner")).status).toBe(502);
    github.status = 201;
    for (let i = 0; i < 4; i += 1) expect((await send("owner")).status).toBe(201);
    const limited = await send("owner");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "too_many_reports",
      message: "You've sent 5 reports in the last hour. Try again later." });
    expect((await send("editor")).status).toBe(201);

    // Fill the shared daily allowance of 50, an hour apart per round.
    while (github.issues.length < 49) {
      github.clock += HOUR_MS;
      for (const who of ["owner", "editor", "viewer"]) {
        for (let i = 0; i < 5 && github.issues.length < 49; i += 1) expect((await send(who)).status).toBe(201);
      }
    }
    github.clock += HOUR_MS;
    const full = await send("viewer");
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ error: "too_many_reports" });
    expect(github.issues).toHaveLength(49);
    github.clock += 24 * HOUR_MS;
    expect((await send("viewer")).status).toBe(201);
  } finally { await h.stop(); }
}, 90_000);

it("accepts a report from the local app's own browser session only", async () => {
  const origin = "http://127.0.0.1:38429";
  const forwarded: [string, string | null][] = [];
  const gateway = createAuthoringHandler(origin, "Bearer local", (request) => {
    forwarded.push([new URL(request.url).pathname, request.headers.get("authorization")]);
    return Promise.resolve(Response.json({ status: "sent" }, { status: 201 }));
  });
  const post = (path: string, headers: Record<string, string> = {}) => gateway.handle(new Request(origin + path, {
    method: "POST", body: "{}",
    headers: { "sec-fetch-site": "same-origin", "x-vera-authoring": "1", ...headers },
  }));
  expect((await post("/api/problem-reports"))?.status).toBe(401);
  const session = await post("/authoring/session", { "x-vera-launch": gateway.launchCode });
  const { sessionProof } = await session!.json() as { sessionProof: string };
  expect((await post("/api/problem-reports", { "x-vera-session": sessionProof }))?.status).toBe(201);
  expect((await post("/api/problem-reports",
    { "x-vera-session": sessionProof, "sec-fetch-site": "cross-site" }))?.status).toBe(403);
  expect(forwarded).toEqual([["/v1/problem-reports", "Bearer local"]]);
});

it("files the description exactly as typed, fenced so it cannot hide the context block", async () => {
  const { h, github, send } = await reportFixture();
  try {
    const typed = "Crash <!-- after `duration < 5`\n```\nstill mine";
    expect((await send("editor", { description: typed })).status).toBe(201);
    expect(github.issues[0]!.body).toBe([
      "````text",
      typed,
      "````",
      "",
      "---",
      "```text",
      "mode: authoring",
      "page: /next",
      "app version: abc123",
      "role: editor",
      `project ID: ${h.projectId}`,
      `reporter account ID: ${h.actors.editor!.principalId}`,
      "```",
    ].join("\n"));
  } finally { await h.stop(); }
}, 90_000);

it("preserves pasted indentation and outer whitespace without blanking the title", async () => {
  const { h, github, send } = await reportFixture();
  try {
    for (const typed of ["    indented\n  next\n", "\n  \n    indented\n  next\n "]) {
      expect((await send("editor", { description: typed })).status).toBe(201);
      const issue = github.issues.at(-1)!;
      expect(issue.title).toBe("indented");
      expect(issue.body).toBe([
        "```text", typed, "```", "", "---", "```text",
        "mode: authoring", "page: /next", "app version: abc123", "role: editor",
        `project ID: ${h.projectId}`, `reporter account ID: ${h.actors.editor!.principalId}`, "```",
      ].join("\n"));
    }
    expect((await send("editor", { description: " \t\n " })).status).toBe(400);
    expect(github.issues).toHaveLength(2);
  } finally { await h.stop(); }
}, 90_000);

it("counts the 5,000-character limit in characters, as typed", async () => {
  const { h, github, send } = await reportFixture();
  try {
    expect((await send("owner", { description: `🎬${"x".repeat(4999)}` })).status).toBe(201);
    expect((await send("owner", { description: `${"x".repeat(5000)}\n` })).status).toBe(400);
    expect((await send("owner", { description: `${"é".repeat(4999)}x` })).status).toBe(201);
    expect((await send("owner", { context: { mode: "authoring", page: `/${"🎬".repeat(499)}`, appVersion: "1" } }))
      .status).toBe(201);
    expect(github.issues).toHaveLength(3);
  } finally { await h.stop(); }
}, 90_000);

it("host startup takes the intake token from the environment and keeps it out of child processes", async () => {
  const env: NodeJS.ProcessEnv = { VERA_INTAKE_GITHUB_TOKEN: "env-intake-token", VERA_INTAKE_REPOSITORY: "example/intake" };
  expect(problemReportsFromEnvironment(env)).toEqual({ token: "env-intake-token", repository: "example/intake" });
  expect(env).toEqual({ VERA_INTAKE_REPOSITORY: "example/intake" });
  expect(problemReportsFromEnvironment({})).toEqual({});

  // Startup reads it before anything else, so even a refused start leaves no token behind.
  const refused: NodeJS.ProcessEnv = { VERA_INTAKE_GITHUB_TOKEN: "env-intake-token" };
  await expect(serveQaFromEnvironment(refused)).rejects.toThrow();
  expect(refused).toEqual({});

  // The config it produces is what the handler sends to GitHub.
  const github = fakeGitHub();
  const h = await accountFixture(false, undefined, undefined, undefined, {
    ...problemReportsFromEnvironment({ VERA_INTAKE_GITHUB_TOKEN: "env-intake-token" }),
    fetch: github.config.fetch!,
  });
  try {
    const sent = await h.request("/api/problem-reports", "owner", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: h.projectId, description: "Broken",
        context: { mode: "authoring", page: "/next", appVersion: "1" } }),
    });
    expect(sent.status).toBe(201);
    expect(github.requests).toEqual([{ url: "https://api.github.com/repos/mbelinkie/vera-intake/issues",
      authorization: "Bearer env-intake-token" }]);
  } finally { await h.stop(); }
}, 90_000);
