import { randomUUID } from "node:crypto";

import { AGENT_PROTOCOL_VERSION, ProjectAgentPairingService } from "@vera/project-builds";
import type { ProjectRenderPresetV2 } from "@vera/contracts/v2";
import type { SettingsView } from "@vera/project-documents";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const hash = (digit: string) => "sha256:" + digit.repeat(64);
const version = "21.2.0.6";
const preset = (slug: string, name: string, fingerprint = hash("a")) =>
  ({ id: "resolve/render-preset/" + slug, name, fingerprint });
const main = preset("review", "My Review MP4");
const backup = preset("backup", "My Backup MP4");
let clock = Date.now() - 60_000;
const testTime = new Date(clock).toISOString();
const pass = (fingerprint: string | null) =>
  ({ outcome: "passed", reason: null, testedAt: testTime, resolveVersion: version, fingerprint });
const found = (entry: ProjectRenderPresetV2) =>
  ({ ...entry, kind: "render_preset", test: pass(entry.fingerprint), unsupported: null });
const complete = { status: "complete", reason: null };

describe("project render presets through the account host", () => {
  let h: Awaited<ReturnType<typeof accountFixture>>;
  let pairing: ProjectAgentPairingService;
  let projectId: string;
  beforeAll(async () => {
    h = await accountFixture();
    pairing = new ProjectAgentPairingService(h.pool, h.auth);
  });
  afterAll(async () => { await h?.stop(); });
  async function createProject() {
    const id = randomUUID();
    await h.documents.createProject(h.actors.owner!, { projectId: id, title: "Synthetic project",
      clientRequestId: randomUUID(), document: { ...h.document, projectId: id, id: randomUUID() } });
    return id;
  }
  beforeEach(async () => {
    projectId = await createProject();
    for (const role of ["editor", "researcher", "viewer"] as const) {
      await h.auth.changeMembership(projectId, h.actors.owner!, h.actors[role]!.principalId, role);
    }
  });

  const path = () => `/authoring/projects/${projectId}/settings`;
  async function read(who = "owner") {
    const response = await h.request(path(), who);
    expect(response.status).toBe(200);
    return await response.json() as SettingsView;
  }
  const write = (baseSettingsRevision: number, setting: string, value: unknown, who = "owner") =>
    h.request(path(), who, { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseSettingsRevision, clientMutationId: randomUUID(), setting, value }) });
  const save = (entries: readonly unknown[], defaultId: string | null, revision: number, who?: string) =>
    write(revision, "renderPresets", { entries, defaultId }, who);

  async function pair(target = projectId, who = "owner") {
    const protocolVersion = AGENT_PROTOCOL_VERSION;
    const offer = await pairing.createOffer(target, h.actors[who]!, { agentLabel: "Synthetic Resolve", protocolVersion });
    return await pairing.consumeOffer({ projectId: target, offerToken: offer.offerToken, protocolVersion, capabilities: ["studio_readback_v1"] });
  }
  async function report(items: unknown[], agent: Awaited<ReturnType<typeof pair>>, target = projectId,
    list: { status: string; reason: string | null } = complete) {
    const response = await fetch(`${h.origin}/v1/agent/projects/${target}/resolve-inventory`, {
      method: "POST", headers: { authorization: "Bearer " + agent.agentToken,
        "content-type": "application/json", "x-agent-credential-version": String(agent.credentialVersion) },
      body: JSON.stringify({
        schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(),
        checkedAt: new Date(++clock).toISOString(), outcome: "checked",
        resolve: { edition: "studio", version }, items, lists: {
          builtin_transition: { status: "partial", reason: "no_enumeration" },
          fusion_transition: complete, title_template: complete, render_preset: list,
        },
      }),
    });
    expect([response.status, await response.json()]).toEqual([200, expect.objectContaining({ recorded: true })]);
  }

  async function refuse(entry: unknown, revision: number, code: string) {
    const response = await save([entry], null, revision);
    expect([response.status, await response.json()]).toEqual([409, expect.objectContaining({
      error: "version_conflict", operationCode: "RENDER_PRESET_UNAVAILABLE", reason: code,
      message: expect.any(String) as unknown,
    })]);
  }

  it("requires matching passed MP4 evidence from the latest list for this project", async () => {
    const old = await read();
    await refuse(main, 0, "no_paired_computer");
    const otherProject = await createProject();
    await report([found(main)], await pair(otherProject), otherProject);
    await refuse(main, 0, "no_paired_computer");
    const unauthorizedCreate = await fetch(h.origin + "/v1/projects", { method: "POST",
      headers: { "content-type": "application/json", authorization: h.bearers.outsider! },
      body: JSON.stringify({
        projectId: otherProject, clientRequestId: randomUUID(), title: "Synthetic project",
        document: { ...h.document, projectId: otherProject, id: randomUUID() },
        settings: { schemaVersion: "authoring-project-settings/v2", id: randomUUID(), projectId: otherProject,
          version: 1, settingsHash: hash("c"), renderPresets: { entries: [main], defaultId: null } },
      }),
    });
    expect([unauthorizedCreate.status, await unauthorizedCreate.json()]).toEqual([400, { error: "invalid_request" }]);
    const computer = await pair();
    await refuse(main, 0, "inventory_not_checked");

    const builtIn = preset("h264-master", "H.264 Master");
    await report([
      found(main),
      { ...found(builtIn), fingerprint: null, test: pass(null) },
      { ...found(preset("untested", "Untested")), test: null },
      { ...found(preset("non-mp4", "ProRes")), test: { ...pass(hash("a")), outcome: "failed", reason: "not_mp4" } },
      { ...found(preset("failed", "Failed render")), test: { ...pass(hash("a")), outcome: "failed", reason: "render_failed" } },
      { ...found(preset("edited", "Edited")), test: pass(hash("b")) },
      { ...found(preset("older-version", "Old Resolve")), test: { ...pass(hash("a")), resolveVersion: "21.1.0.1" } },
      { ...found(preset("upload", "Upload")), unsupported: { code: "may_upload", missing: [] } },
    ], computer);
    const { renderPresets, ...stable } = await read();
    const { renderPresets: oldProjection, ...oldSettings } = old;
    expect(stable).toEqual(oldSettings);
    expect(oldProjection).toMatchObject({ defaultId: null, entries: [], unavailableReason: { code: "no_project_presets" } });
    expect(renderPresets?.candidates.find(entry => entry.id === builtIn.id)).toMatchObject({
      fingerprint: null, reason: { code: "preset_unreadable",
        message: "VERA couldn't read this preset's settings, so it couldn't tell if they change later." },
    });
    for (const [entry, code] of [
      [builtIn, "preset_unreadable"], [preset("untested", "Untested"), "not_tested"],
      [preset("non-mp4", "ProRes"), "not_mp4"], [preset("failed", "Failed render"), "render_failed"],
      [preset("edited", "Edited"), "item_changed"], [preset("older-version", "Old Resolve"), "resolve_changed"],
      [preset("upload", "Upload"), "may_upload"], [backup, "missing"],
      [{ ...main, name: "Forged name" }, "preset_changed"], [{ ...main, fingerprint: hash("b") }, "preset_changed"],
    ] as const) await refuse(entry, 0, code);
    expect((await save([main, main], null, 0)).status).toBe(400);
    expect((await save([main], backup.id, 0)).status).toBe(400);
    expect((await save([{ ...main, id: "resolve/native/simple/push" }], null, 0)).status).toBe(400);
    expect((await save([{ ...main, fingerprint: null }], null, 0)).status).toBe(400);
    const put = await fetch(`${h.origin}/v1/projects/${projectId}/settings`, { method: "PUT",
      headers: { "content-type": "application/json", authorization: h.bearers.owner! },
      body: JSON.stringify({ clientMutationId: randomUUID(), expectedSettingsRevision: 0, settings: {
        schemaVersion: "authoring-project-settings/v2", id: randomUUID(), projectId, version: 1,
        settingsHash: hash("c"), renderPresets: { entries: [backup], defaultId: null },
      } }),
    });
    expect([put.status, await put.json()]).toEqual([409, expect.objectContaining({ reason: "missing" })]);
    const latest = await pair();
    await report([found(backup)], latest);
    expect((await read()).renderPresets?.computerId).toBe(latest.agentId);
    await refuse(main, 0, "missing");
    await pairing.revokeAgent(projectId, h.actors.owner!, latest.agentId);
    expect((await read()).renderPresets?.computerId).toBe(computer.agentId);
    expect((await read()).settingsRevision).toBe(0);
  });

  it("uses the latest still-authorized computer after a pairing Producer is demoted", async () => {
    const computer = await pair();
    await report([found(main)], computer);
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    const latest = await pair(projectId, "editor");
    await report([found(backup)], latest);
    expect((await read()).renderPresets?.computerId).toBe(latest.agentId);

    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    const heartbeat = await fetch(`${h.origin}/v1/agent/projects/${projectId}/heartbeat`, {
      method: "POST", headers: { authorization: "Bearer " + latest.agentToken,
        "x-agent-credential-version": String(latest.credentialVersion) },
    });
    expect([heartbeat.status, await heartbeat.json()]).toEqual([401, { error: "agent_authentication_required" }]);
    expect((await read()).renderPresets).toMatchObject({ computerId: computer.agentId, candidates: [main] });
    await refuse(backup, 0, "missing");
    expect((await save([main], null, 0)).status).toBe(200);
  });

  it("allows all settings readers to see saved presets, and saves separately from script edits", async () => {
    const computer = await pair();
    await report([found(main), found(backup)], computer);
    for (const role of ["editor", "researcher", "viewer"]) expect((await save([main], null, 0, role)).status).toBe(403);
    expect((await h.request(path(), "outsider")).status).toBe(403);
    const head = await h.documents.getDocument(projectId, h.actors.editor!);
    const writeSessionId = await h.auth.openWriteSession(projectId, h.actors.editor!);
    expect((await save([main, backup], main.id, 0)).status).toBe(200);
    expect(await h.documents.getDocument(projectId, h.actors.editor!)).toEqual(head);
    await expect(h.documents.putDocument(projectId, h.actors.editor!, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), writeSessionId,
      document: { ...head.document, title: "Editor still working" },
    })).resolves.toMatchObject({ revision: head.revision + 1 });
    const view = await read();
    expect(view.settings?.renderPresets).toEqual({ entries: [main, backup], defaultId: main.id });
    expect(view.renderPresets).toMatchObject({ computerId: computer.agentId, defaultState: "usable", unavailableReason: null,
      entries: [{ ...main, state: "usable" }, { ...backup, state: "usable" }] });
    for (const role of ["editor", "researcher", "viewer"]) expect(await read(role)).toEqual(view);
  });

  it("distinguishes edits, renames, and re-testing without rewriting saved settings or the default", async () => {
    const computer = await pair();
    await report([found(main), found(backup)], computer);
    expect((await save([main, backup], null, 0)).status).toBe(200);
    const choose = (id: string) => save([main, backup], id, 1);
    expect((await choose(main.id)).status).toBe(200);
    const before = await read();
    const edited = { ...main, fingerprint: hash("b") };
    await report([found(edited), { ...found(backup), test: null }], computer);
    expect((await read()).renderPresets).toMatchObject({
      entries: [{ ...main, state: "changed" }, { ...backup, state: "needs_testing", reason: { code: "not_tested" } }],
      defaultId: main.id, defaultState: "choose_another", unavailableReason: { code: "preset_changed" },
    });
    const renamed = preset("review-renamed", "Renamed MP4", main.fingerprint);
    const refusedDefault = await save([main, backup], backup.id, 2);
    expect([refusedDefault.status, await refusedDefault.json()])
      .toEqual([409, expect.objectContaining({ reason: "not_tested" })]);
    await report([found(renamed), found(backup)], computer);
    const view = await read();
    expect(view).toMatchObject({ settingsRevision: before.settingsRevision, digest: before.digest, settings: before.settings,
      renderPresets: { defaultId: main.id, defaultState: "choose_another", unavailableReason: null,
        entries: [{ ...main, state: "missing" }, { ...backup, state: "usable" }] } });
    await report([], computer, projectId, { status: "unavailable", reason: "no_open_project" });
    expect((await read()).renderPresets?.entries).toMatchObject([
      { ...main, state: "missing" }, { ...backup, state: "needs_testing", reason: { code: "no_open_project" } },
    ]);
    await report([found(backup)], computer, projectId, { status: "partial", reason: "too_many_items" });
    await refuse(renamed, 2, "too_many_items");
    expect((await save([backup], null, 2)).status).toBe(200);
    expect((await read()).renderPresets).toMatchObject({ defaultId: null, defaultState: "none", entries: [backup] });
  });

  it("merges simultaneous disjoint settings edits and reports a conflict on the preset list", async () => {
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    await report([found(main), found(backup)], await pair());
    const changes = await Promise.all([save([backup, main], null, 0), write(0, "hideEncodedBars", true, "editor")]);
    expect(changes.map(response => response.status)).toEqual([200, 200]);
    expect(await read()).toMatchObject({ settingsRevision: 2, settings: { hideEncodedBars: true,
      renderPresets: { entries: [backup, main], defaultId: null } } });
    const competing = await Promise.all([save([backup, main], main.id, 2), save([backup, main], backup.id, 2, "editor")]);
    expect(competing.map(response => response.status).sort()).toEqual([200, 409]);
    const head = await read();
    expect(head.settingsRevision).toBe(3);
    expect(await competing.find(response => response.status === 409)?.json()).toMatchObject({
      error: "setting_conflict", setting: "renderPresets", currentValue: head.settings?.renderPresets,
    });
  });
});
