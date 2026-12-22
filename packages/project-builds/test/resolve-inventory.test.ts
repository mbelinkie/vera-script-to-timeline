import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import {
  applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool, type SuiteIdentityPort,
} from "@vera/project-authorization";
import { applyProjectDocumentsMigration } from "@vera/project-documents";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectAgentAuthenticationService } from "../src/agent-auth.js";
import { createProjectBuildHttpHandler } from "../src/http-builds.js";
import { applyProjectBuildsMigration } from "../src/migration.js";
import { AGENT_PROTOCOL_VERSION, ProjectAgentPairingService } from "../src/pairing.js";
import {
  ProjectResolveInventoryService, type ResolveComputer, type ResolveInventoryItem, testedTransitionsForBuild,
} from "../src/resolve-inventory.js";
import type { ProjectBuildStatusService } from "../src/status.js";
import type { ProjectBuildSubmissionService } from "../src/submission.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only verified identity adapter and PGlite port. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const CROSS = "resolve/native/simple/cross-dissolve";
const PUSH = "resolve/native/simple/push";
const FUSION_CROSS = "resolve/fusion/transition/cross-dissolve-1a2b3c4d5e6f";
const CARD = "resolve/fusion/title/harbor-quote-card-0a0a0a0a0a0a";
const H264 = "resolve/render-preset/h-264-master-0b0b0b0b0b0b";
const V = "21.2.0.6";
const hash = (digit: string) => "sha256:" + digit.repeat(64);
const START = Date.parse("2026-12-22T16:00:00.000Z");
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

interface Item { id: string; kind: string; name: string; fingerprint: string | null; unsupported: unknown; test: unknown }
const passed = (minutes: number, fingerprint: string | null = null, resolveVersion = V) =>
  ({ outcome: "passed", reason: null, testedAt: at(minutes), resolveVersion, fingerprint });
const item = (id: string, kind: string, name: string, more: Partial<Item> = {}): Item =>
  ({ id, kind, name, fingerprint: null, unsupported: null, test: null, ...more });
const cross = item(CROSS, "builtin_transition", "Cross Dissolve", { test: passed(0) });
const preset = item(H264, "render_preset", "H.264 Master", { fingerprint: hash("b"), test: passed(0, hash("b")) });
const fusion = item(FUSION_CROSS, "fusion_transition", "Cross Dissolve", { fingerprint: hash("c") });
const card = item(CARD, "title_template", "Harbor Quote Card",
  { fingerprint: hash("d"), unsupported: { code: "no_field_map", missing: ["citation", "italicStart"] } });

const complete = { status: "complete", reason: null };
const LISTS = {
  builtin_transition: { status: "partial", reason: "no_enumeration" },
  fusion_transition: complete, title_template: complete, render_preset: complete,
};
const checked = (minutes: number, items: unknown[] = [cross, preset, fusion, card], more: Record<string, unknown> = {}) => ({
  schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(), checkedAt: at(minutes), outcome: "checked",
  resolve: { edition: "studio", version: V }, lists: LISTS, items, ...more,
});
const unchecked = (minutes: number, outcome: string) => ({
  schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(), checkedAt: at(minutes), outcome,
  resolve: null, lists: null, items: null,
});

const identity: SuiteIdentityPort = {
  authenticate: async (request) => {
    const subject = request.headers.get("x-synthetic-suite-subject");
    if (!subject) throw new Error("unverified");
    return { issuer: "test.suite", subject };
  },
};

describe("what Resolve on each paired computer offers (#1317)", () => {
  let db: PGlite;
  let auth: ProjectAuthorizationService;
  let api: (request: Request) => Promise<Response>;
  let pairing: ProjectAgentPairingService;
  const actors: Record<string, { principalKind: "user"; principalId: string }> = {};
  let project: string;
  const clock = { ms: START };

  beforeAll(async () => {
    db = new PGlite();
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectBuildsMigration(db);
    const pool: SqlPool = { connect: async () => db };
    auth = new ProjectAuthorizationService(pool);
    for (const subject of ["producer", "editor", "researcher", "viewer", "stranger"]) {
      actors[subject] = await auth.resolveActor({ issuer: "test.suite", subject }) as typeof actors[string];
    }
    const now = () => new Date(clock.ms);
    const agents = new ProjectAgentAuthenticationService(pool, auth, now);
    pairing = new ProjectAgentPairingService(pool, auth, now);
    api = createProjectBuildHttpHandler({ identity, authorization: auth,
      submissions: {} as ProjectBuildSubmissionService, status: {} as ProjectBuildStatusService,
      resolveInventory: new ProjectResolveInventoryService(auth, agents, now) });
  });
  afterAll(async () => { await db.close(); });
  beforeEach(async () => {
    clock.ms = START + 24 * 3_600_000;
    project = randomUUID();
    await db.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) " +
      "VALUES ($1,'Synthetic',$2,$3,$4)", [project, actors.producer!.principalId, randomUUID(), hash("a")]);
    for (const role of ["producer", "editor", "researcher", "viewer"]) {
      await db.query("INSERT INTO vera_project_members(project_id,actor_id,role) VALUES($1,$2,$3)",
        [project, actors[role]!.principalId, role]);
    }
  });

  async function pair(label = "Edit bay Mac") {
    const offer = await pairing.createOffer(project, actors.producer as never,
      { agentLabel: label, protocolVersion: AGENT_PROTOCOL_VERSION });
    return await pairing.consumeOffer({ projectId: project, offerToken: offer.offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["studio_readback_v1"] });
  }
  type Agent = Awaited<ReturnType<typeof pair>>;
  const send = (agent: Agent, body: unknown, projectId = project) => api(new Request(
    `http://127.0.0.1/v1/agent/projects/${projectId}/resolve-inventory`, { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Bearer ${agent.agentToken}`,
        "x-agent-credential-version": String(agent.credentialVersion) } }));
  const report = async (agent: Agent, body: unknown) => {
    const response = await send(agent, body);
    expect([response.status, await response.json()]).toEqual([200, expect.objectContaining({ recorded: true })]);
  };
  const read = (subject: string) => api(new Request(`http://127.0.0.1/v1/projects/${project}/resolve-inventory`,
    { headers: { "x-synthetic-suite-subject": subject } }));
  const computers = async (subject = "producer") =>
    (await (await read(subject)).json() as { computers: ResolveComputer[] }).computers;
  const only = async (): Promise<ResolveComputer> => {
    const all = await computers();
    expect(all).toHaveLength(1);
    return all[0]!;
  };
  const find = (computer: ResolveComputer, id: string): ResolveInventoryItem =>
    computer.items.find((entry) => entry.id === id)!;

  it.each(["not_running", "not_found", "no_connection", "busy"])(
    "keeps the last list and marks nothing missing when the check ends in %s", async (outcome) => {
      const agent = await pair();
      await report(agent, checked(1));
      const before = await only();
      await report(agent, unchecked(10, outcome));
      const after = await only();
      expect(after.items).toEqual(before.items);
      expect(after.items.every((entry) => entry.missingSince === null)).toBe(true);
      expect(after.lastCheck).toEqual({ at: at(1), edition: "studio", version: V });
      expect(after.lists).toEqual(before.lists);
      expect(after.lastAttempt).toMatchObject({ at: at(10), outcome, reason: { code: outcome } });
      expect(find(after, CROSS).selectable).toBe(true);
    });

  it("says so plainly when Resolve has never been checked on this computer", async () => {
    const agent = await pair();
    expect(await only()).toMatchObject({ name: "Edit bay Mac", lastAttempt: null, lastCheck: null, lists: null, items: [] });
    await report(agent, unchecked(1, "not_running"));
    const computer = await only();
    expect(computer).toMatchObject({ lastCheck: null, items: [] });
    expect(computer.lastAttempt?.reason?.message).toBe("Resolve isn't running. This computer hasn't completed a check yet.");
  });

  it("reports an item that is gone with both check times, and clears it when it returns", async () => {
    const agent = await pair();
    await report(agent, checked(1));
    await report(agent, unchecked(5, "not_running"));
    await report(agent, checked(10, [cross, fusion, card]));
    expect(find(await only(), H264)).toMatchObject({ lastSeenAt: at(1), missingSince: at(10), selectable: false,
      reason: { code: "missing" } });
    // A later check still names the first check that missed it.
    await report(agent, checked(20, [cross, fusion, card]));
    expect(find(await only(), H264)).toMatchObject({ lastSeenAt: at(1), missingSince: at(10) });
    await report(agent, checked(30));
    expect(find(await only(), H264)).toMatchObject({ lastSeenAt: at(30), missingSince: null, selectable: true });
  });

  it("never marks an item gone from a list it could not read completely", async () => {
    const agent = await pair();
    await report(agent, checked(1));
    await report(agent, checked(10, [], { lists: { ...LISTS,
      fusion_transition: { status: "partial", reason: "folder_unreadable" },
      render_preset: { status: "unavailable", reason: "no_open_project" } } }));
    const computer = await only();
    // Built-in transitions can't be listed, so an absent one proves nothing.
    for (const id of [CROSS, FUSION_CROSS, H264]) expect(find(computer, id).missingSince).toBeNull();
    expect(find(computer, CARD).missingSince).toBe(at(10));
    expect(computer.lists?.render_preset).toMatchObject({ status: "unavailable", readAt: at(1), reason: { code: "no_open_project" } });
    expect(computer.lists?.fusion_transition.readAt).toBe(at(10));
    expect((await send(agent, checked(20, [], { lists: { ...LISTS, builtin_transition: complete } }))).status).toBe(400);
  });

  it("lets only an item that passed here be selected, and says why for every other", async () => {
    const agent = await pair();
    const failed = { outcome: "failed", reason: "not_mp4", testedAt: at(0), resolveVersion: V, fingerprint: hash("e") };
    const id = (suffix: string) => `resolve/render-preset/${suffix}`;
    await report(agent, checked(1, [
      cross, preset, fusion, card,
      item(PUSH, "builtin_transition", "Push", { test: passed(0) }),
      item(id("untested"), "render_preset", "Untested"),
      item(id("failed"), "render_preset", "ProRes", { fingerprint: hash("e"), test: failed }),
      item(id("edited"), "render_preset", "Edited", { fingerprint: hash("f"), test: passed(0, hash("e")) }),
      item(id("older"), "render_preset", "Older", { test: passed(0, null, "21.1.1.10") }),
      item(id("newer-agent"), "render_preset", "New code",
        { test: { ...failed, reason: "some_future_code", fingerprint: null } }),
    ]));
    const computer = await only();
    expect(Object.fromEntries(computer.items.map((entry) => [entry.name + "/" + entry.kind, entry.reason?.code ?? "selectable"])))
      .toEqual({
        "Cross Dissolve/builtin_transition": "selectable", "Cross Dissolve/fusion_transition": "not_tested",
        "Push/builtin_transition": "no_build_route", "Harbor Quote Card/title_template": "no_field_map",
        "H.264 Master/render_preset": "selectable", "Untested/render_preset": "not_tested",
        "ProRes/render_preset": "not_mp4", "Edited/render_preset": "item_changed",
        "Older/render_preset": "resolve_changed", "New code/render_preset": "some_future_code",
      });
    for (const entry of computer.items) {
      expect(entry.selectable).toBe(entry.reason === null);
      if (entry.reason) expect(entry.reason.message.length).toBeGreaterThan(10);
    }
    expect(find(computer, CARD).reason?.message)
      .toBe("VERA doesn't know which of this template's fields to fill. Missing: citation, italic start.");
  });

  it("needs a new test after Resolve is updated, and says when Build isn't cleared for that version", async () => {
    const agent = await pair();
    await report(agent, checked(1));
    const updated = { resolve: { edition: "studio", version: "21.3.0.2" } };
    await report(agent, checked(10, [cross, preset], updated));
    expect(find(await only(), CROSS).reason?.code).toBe("resolve_changed");
    await report(agent, checked(20, [{ ...cross, test: passed(15, null, "21.3.0.2") }], updated));
    expect(find(await only(), CROSS).reason?.code).toBe("build_not_cleared");
  });

  it("shows every member which computer checked and when, and nobody else", async () => {
    const first = await pair("Edit bay Mac");
    await pair("Laptop");
    await report(first, checked(1));
    const seen = await computers("producer");
    expect(seen.map((entry) => [entry.name, entry.lastCheck?.at ?? null])).toEqual([["Edit bay Mac", at(1)], ["Laptop", null]]);
    // One computer's result never makes an item available on another.
    expect(seen[1]!.items).toEqual([]);
    for (const subject of ["editor", "researcher", "viewer"]) expect(await computers(subject)).toEqual(seen);
    expect((await read("stranger")).status).toBe(403);
    expect((await api(new Request(`http://127.0.0.1/v1/projects/${project}/resolve-inventory`))).status).toBe(401);
    await pairing.revokeAgent(project, actors.producer as never, first.agentId);
    expect((await computers()).map((entry) => entry.name)).toEqual(["Laptop"]);
    expect((await send(first, checked(5))).status).toBe(401);
  });

  it("accepts a resend once and refuses a changed or older report without touching the list", async () => {
    const agent = await pair();
    const original = checked(10);
    await report(agent, original);
    await report(agent, original);
    const before = await only();
    expect((await db.query("SELECT 1 FROM stt_resolve_checks WHERE project_id=$1", [project])).rows).toHaveLength(1);
    expect((await send(agent, { ...original, items: [] })).status).toBe(409);
    expect((await send(agent, checked(5, []))).status).toBe(409);
    expect((await send(agent, checked(24 * 60 + 6, []))).status).toBe(400); // clock too far ahead
    expect(await only()).toEqual(before);
    await expect(db.query("DELETE FROM stt_resolve_checks")).rejects.toThrow("append-only");
  });

  it("refuses malformed reports whole, including any list from a Resolve that wasn't reached", async () => {
    const agent = await pair();
    const bad: unknown[] = [
      null, [], { ...checked(1), extra: true }, { ...checked(1), schemaVersion: "v2" },
      { ...checked(1), checkId: "x" }, { ...checked(1), checkedAt: "2026-02-30T00:00:00Z" },
      { ...unchecked(1, "not_running"), items: [] }, { ...checked(1), outcome: "not_running" },
      checked(1, [cross, cross]), checked(1, [{ ...cross, kind: "render_preset" }]),
      checked(1, [{ ...cross, name: "/Users/someone\u0000" }]), checked(1, [{ ...cross, name: "\ud800" }]),
      checked(1, [{ ...cross, selectable: true }]),
      checked(1, [{ ...cross, test: { ...passed(0), reason: "not_accepted" } }]),
      checked(1, [{ ...cross, test: passed(2) }]), // tested after the check that reports it
      checked(1, [preset], { lists: { ...LISTS, render_preset: { status: "unavailable", reason: "read_failed" } } }),
      checked(1, [], { resolve: { edition: "studio", version: "21.2" } }),
    ];
    const statuses = [];
    for (const body of bad) statuses.push((await send(agent, body)).status);
    expect(statuses).toEqual(bad.map(() => 400));
    expect(await only()).toMatchObject({ lastAttempt: null, items: [] });
  });

  it("accepts the exact message the Mac side produces from its example answers", async () => {
    // tests/test_resolve_inventory.py asserts that the Python agent writes this file's contents.
    const golden = JSON.parse(readFileSync(new URL(
      "../../../tests/data/resolve_inventory/report.golden.json", import.meta.url), "utf8")) as unknown;
    const agent = await pair();
    await report(agent, golden);
    const outcome = Object.fromEntries((await only()).items.map((entry) =>
      [`${entry.kind}: ${entry.name}`, entry.reason?.code ?? "selectable"]));
    expect(outcome).toEqual({
      "builtin_transition: Cross Dissolve": "selectable", "builtin_transition: Edge Wipe": "not_tested",
      "builtin_transition: Push": "not_accepted",
      "fusion_transition: Cross Dissolve": "not_tested", "fusion_transition: Whip Pan": "wrong_placement",
      "render_preset: H.264 Master": "selectable", "render_preset: ProRes 422 HQ": "not_mp4",
      "render_preset: YouTube - 1080p": "may_upload",
      "title_template: EV24 Lower Third": "selectable", "title_template: Harbor Name Strap": "no_field_map",
      "title_template: Harbor Quote Card": "no_field_map", "title_template: Ready Quote": "quote_not_installed",
    });
  });

  it("gives Build exactly the transitions this computer may use", async () => {
    const agent = await pair();
    await report(agent, checked(1));
    expect(testedTransitionsForBuild(await only())).toEqual([
      { id: CROSS, selectable: true },
      { id: FUSION_CROSS, selectable: false, reason: "Not tested on this computer yet." },
    ]);
  });
});
