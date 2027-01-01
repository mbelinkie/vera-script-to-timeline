import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { barsKind, createProjectSettings, jumpCutsKind, lowAudioKind, motionKind, paceInUse, paceKind, stillKind, titleKind } from "../browser/next/project-settings.js";
import { createSettingController, type SettingKind } from "../browser/next/setting-controller.js";

const projectId = randomUUID();
const hash = (rev: number) => "sha256:" + rev.toString(16).padStart(64, "0");
const measured = { sampleMediaReferenceId: randomUUID(), spokenWords: 300, durationMs: 120_000, wordsPerMinute: 150 };
const view = (rev: number, settings: Record<string, unknown> | null, effective: Record<string, unknown> = {}) => ({
  projectId, settingsRevision: rev, digest: rev ? hash(rev) : null, settings, effective });

describe("project settings kinds", () => {
  it("reads an unset setting as what VERA does today, not as the design's sample", () => {
    expect(stillKind.read(view(0, null), projectId)).toMatchObject({ value: 3000, stored: null });
    expect(barsKind.read(view(2, {}), projectId)).toMatchObject({ value: false, stored: null });
    expect(motionKind.read(view(2, {}), projectId)).toMatchObject({ value: { mode: "automatic" }, stored: null });
    expect(jumpCutsKind.read(view(0, null, { allowJumpCuts: false }), projectId)).toMatchObject({ value: false, stored: null });
    const pace = { source: "manual", manualWordsPerMinute: 150 };
    expect(paceKind.read(view(0, null, { narrationPace: pace }), projectId)).toMatchObject({ value: pace, stored: null });
  });
  it("refuses values the saved format would not hold", () => {
    const id = randomUUID();
    for (const wpm of [59, 261, 150.5]) expect(() => paceKind.patch(0, { source: "manual", manualWordsPerMinute: wpm }, id)).toThrow();
    for (const ms of [0, -1, 1.5]) expect(() => stillKind.patch(0, ms, id)).toThrow();
    expect(() => barsKind.patch(0, "on", id)).toThrow();
    for (const value of [-60.1, 0.1, NaN, Infinity]) expect(() => lowAudioKind.patch(0, value, id)).toThrow();
    for (const title of ["", " padded ", "x".repeat(301)]) expect(() => titleKind.patch(1, title, id)).toThrow();
    // Our default must agree with the server's.
    expect(() => paceKind.read(view(0, null, { narrationPace: { source: "manual", manualWordsPerMinute: 160 } }), projectId)).toThrow();
  });
  it("uses the measured pace only when it is the chosen source", () => {
    expect(paceInUse({ source: "measured", manualWordsPerMinute: 170, measured })).toEqual({ source: "measured", wpm: 150 });
    expect(paceInUse({ source: "manual", manualWordsPerMinute: 170, measured })).toEqual({ source: "manual", wpm: 170 });
  });
});

const cases: [string, SettingKind<never>, unknown, unknown][] = [
  ["visualOnlyStillDurationMs", stillKind as never, 5500, 3000],
  ["imageMotionDefault", motionKind as never, { mode: "none" }, { mode: "automatic" }],
  ["hideEncodedBars", barsKind as never, true, false],
  ["allowJumpCuts", jumpCutsKind as never, true, false],
  ["rowAudioLowAttenuationDb", lowAudioKind as never, -7.5, -15],
  ["narrationPace", paceKind as never, { source: "manual", manualWordsPerMinute: 172 }, { source: "manual", manualWordsPerMinute: 150 }],
];
describe.each(cases)("%s", (key, kind, next, unset) => {
  const answer = (rev: number, value: unknown) => Response.json(view(rev, value === null ? {} : { [key]: value }, { [key]: value ?? unset }));
  const setup = (role: string) => {
    const request = vi.fn<typeof fetch>(), id = randomUUID();
    return { request, id, controller: createSettingController(kind, { projectId, headers: {}, role, request, mutationId: () => id }) };
  };
  it("saves only its own key and confirms by reading back", async () => {
    const { controller, request, id } = setup("producer");
    request.mockResolvedValueOnce(answer(1, null));
    await controller.open();
    controller.edit(next as never);
    request.mockResolvedValueOnce(Response.json({ projectId, clientMutationId: id, settingsRevision: 2, digest: hash(2),
      setting: key, value: next, duplicateDelivery: false })).mockResolvedValueOnce(answer(2, next));
    await controller.save();
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string)).toEqual({ baseSettingsRevision: 1, setting: key, value: next, clientMutationId: id });
    expect(controller.state()).toMatchObject({ phase: "ready", current: { stored: next } });
    expect(controller.state().message).toMatch(/^Saved (?:[1-9]|1[0-2]):[0-5]\d [ap]m(?: |$)/u);
  });
  it.each(["editor", "viewer", "researcher"])("never writes for %s", async role => {
    const { controller, request } = setup(role);
    request.mockResolvedValueOnce(answer(1, null));
    await controller.open();
    controller.edit(next as never); await controller.save(); await controller.save(true);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("a live role change", () => {
  const answer = (rev: number, value: boolean | null) => Response.json(view(rev, value === null ? {} : { hideEncodedBars: value }));
  it("uses the renewed access, shows a reader only what is in effect, and gives the unsaved change back", async () => {
    const request = vi.fn<typeof fetch>();
    const settings = createProjectSettings({ projectId, headers: { "X-VERA-CSRF": "old" }, role: "producer", request });
    request.mockResolvedValueOnce(answer(1, null));
    await settings.bars.open();
    settings.bars.edit(true);
    request.mockResolvedValueOnce(Response.json({}, { status: 409 })).mockResolvedValueOnce(answer(2, null));
    await settings.bars.save();
    expect(settings.bars.state()).toMatchObject({ phase: "conflict", intended: true, writable: true });
    settings.setAccess({ role: "editor", headers: { "X-VERA-CSRF": "new" } });
    expect(settings.writable).toBe(false);
    expect(settings.bars.state()).toMatchObject({ phase: "ready", draft: false, intended: null, message: "", writable: false });
    await settings.bars.resolveConflict(true);
    expect(request).toHaveBeenCalledTimes(3);
    settings.setAccess({ role: "producer", headers: { "X-VERA-CSRF": "new" } });
    expect(settings.bars.state()).toMatchObject({ phase: "conflict", intended: true, writable: true });
    request.mockResolvedValueOnce(answer(2, null));
    await settings.bars.reload();
    expect(request.mock.calls.at(-1)![1]!.headers).toEqual({ "X-VERA-CSRF": "new" });
    settings.dispose();
  });
});

it("drops conflict attribution when the verified value has moved on", async () => {
  const key = "visualOnlyStillDurationMs";
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(view(1, { [key]: 5000 })))
    .mockResolvedValueOnce(Response.json({ setting: key, currentValue: 6000, currentSettingsRevision: 2,
      currentChangedBy: "Sam Lee", currentChangedAt: "2026-12-27T15:04:00.000Z" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...view(3, { [key]: 7000 }), settingChange: {
      setting: key, currentValue: 6000, currentSettingsRevision: 3,
      currentChangedBy: "Sam Lee", currentChangedAt: "2026-12-27T15:04:00.000Z",
    } }));
  const controller = createSettingController(stillKind, { projectId, headers: {}, role: "producer", request, mutationId: randomUUID });
  await controller.open();
  controller.edit(8000);
  await controller.save();
  expect(controller.state()).toMatchObject({ phase: "conflict", current: { value: 7000 } });
  expect(controller.state().conflictName).toBeUndefined();
  expect(controller.state().message).toContain("Now in effect: 7 s.");
});

describe("project name", () => {
  it("keeps an unsaved typed name dirty even after archive removes write access", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      project: { projectId, projectVersion: 4, title: "Old", linkedResearchProjectIds: [] },
    }));
    const settings = createProjectSettings({ projectId, headers: {}, role: "producer", request, sharedCatalog: true });
    await settings.title.open();
    expect(settings.hasUnsavedName()).toBe(false);
    settings.setNameDraft("Old");
    expect(settings.hasUnsavedName()).toBe(false);
    settings.setNameDraft("");
    expect(settings.hasUnsavedName()).toBe(true);
    settings.setNameDraft("  My next name  ");
    settings.setAccess({ role: "viewer", headers: {}, archived: true });
    expect(settings.hasUnsavedName()).toBe(true);
    expect(settings.nameDraft).toBe("  My next name  ");
    expect(settings.title.state().current?.value).toBe("Old");
    settings.setNameDraft(undefined);
    expect(settings.hasUnsavedName()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    settings.dispose();
  });

  it("is saved in the VERA catalog where the catalog owns it, by the person using the page", async () => {
    const request = vi.fn<typeof fetch>(), id = randomUUID(), actorId = randomUUID();
    const settings = createProjectSettings({ projectId, headers: { "X-VERA-CSRF": "authoring" }, role: "producer", request,
      mutationId: () => id, sharedCatalog: true, actorId });
    request.mockResolvedValueOnce(Response.json(project(4, "Old")));
    await settings.title.open();
    settings.title.edit("x".repeat(161)); // longer than the catalog allows
    expect(settings.title.state().draft).toBe("Old");
    settings.title.edit("New");
    request.mockResolvedValueOnce(Response.json({ authenticated: true, user: { id: actorId }, csrfToken: "research" }))
      .mockResolvedValueOnce(Response.json({ id: projectId, name: "New", version: 5 }))
      .mockResolvedValueOnce(Response.json(project(5, "New")));
    await settings.title.save();
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/authoring/projects/" + projectId, "/api/session",
      "/api/projects/" + projectId, "/authoring/projects/" + projectId]);
    const sent = request.mock.calls[2]![1]!;
    expect([sent.method, sent.headers]).toEqual(["PATCH", { "Content-Type": "application/json", "X-VERA-CSRF": "research" }]);
    expect(JSON.parse(sent.body as string)).toEqual({ name: "New", expectedVersion: 4, idempotencyKey: id });
    expect(settings.title.state()).toMatchObject({ phase: "ready", current: { value: "New", revision: 5 } });
    settings.dispose();
  });
  it("reads the shared name after Research's plain stale-version refusal", async () => {
    const request = vi.fn<typeof fetch>(), actorId = randomUUID();
    const settings = createProjectSettings({ projectId, headers: {}, role: "producer", request, sharedCatalog: true, actorId });
    request.mockResolvedValueOnce(Response.json(project(4, "Old")));
    await settings.title.open();
    settings.title.edit("Mine");
    request.mockResolvedValueOnce(Response.json({ authenticated: true, user: { id: actorId }, csrfToken: "research" }))
      .mockResolvedValueOnce(Response.json({
        error: { code: "conflict", message: "The project version is stale.", retryable: false },
      }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(project(5, "Theirs")));
    await settings.title.save();
    expect(settings.title.state()).toMatchObject({ phase: "conflict", current: { value: "Theirs" } });
    expect(settings.title.state().message).toContain("Now in effect: “Theirs”.");
    expect(settings.title.state().conflictName).toBeUndefined();
    settings.dispose();
  });
  it.each([["another person", { user: { id: randomUUID() }, csrfToken: "research" }], ["nobody", { authenticated: false }]])(
    "sends no rename when Research is signed in as %s", async (_who, session) => {
      const request = vi.fn<typeof fetch>();
      const settings = createProjectSettings({ projectId, headers: {}, role: "producer", request, sharedCatalog: true, actorId: randomUUID() });
      request.mockResolvedValueOnce(Response.json(project(4, "Old")));
      await settings.title.open();
      settings.title.edit("New");
      request.mockResolvedValueOnce(Response.json(session));
      await settings.title.save();
      expect(request).toHaveBeenCalledTimes(2);
      expect(settings.title.state().phase).toBe("unavailable");
      settings.dispose();
    });
  const project = (projectVersion: number, title: string) => ({ project: { projectId, projectVersion, title, linkedResearchProjectIds: [] } });
  it("renames against the version it read, tells the page, and keeps the attempt through a conflict", async () => {
    const request = vi.fn<typeof fetch>(), id = randomUUID(), onTitle = vi.fn();
    const settings = createProjectSettings({ projectId, headers: {}, role: "producer", request, mutationId: () => id, onTitle });
    request.mockResolvedValueOnce(Response.json(project(4, "Old")));
    await settings.title.open();
    settings.title.edit("New");
    request.mockResolvedValueOnce(Response.json({ ...project(5, "New"), clientMutationId: id, duplicateDelivery: false }))
      .mockResolvedValueOnce(Response.json(project(5, "New")));
    await settings.title.save();
    expect(request.mock.calls[1]![0]).toBe("/authoring/projects/" + projectId);
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string)).toEqual({ expectedProjectVersion: 4, clientMutationId: id, title: "New" });
    expect(onTitle.mock.calls).toEqual([["Old"], ["New"]]);
    settings.title.edit("Mine");
    request.mockResolvedValueOnce(Response.json({}, { status: 409 })).mockResolvedValueOnce(Response.json(project(6, "Theirs")));
    await settings.title.save();
    expect(settings.title.state()).toMatchObject({ phase: "conflict", intended: "Mine", current: { value: "Theirs" },
      message: "Now in effect: “Theirs”. Your change, “Mine”, wasn’t saved. It’s kept here so you can apply it again." });
    settings.dispose();
  });
});

it("keeps signed-in catalog member capability separate from local member codes", () => {
  const actorId = randomUUID(), id = randomUUID();
  const local = createProjectSettings({ projectId: id, actorId, signedIn: true, role: "producer", headers: {} });
  const shared = createProjectSettings({ projectId: id, actorId, signedIn: true, sharedCatalog: true, role: "producer", headers: {} });
  const anonymous = createProjectSettings({ projectId: id, actorId, sharedCatalog: true, role: "producer", headers: {} });
  try {
    expect(local.canManageMembers).toBe(true);
    expect(local.canManageCatalogMembers).toBe(false);
    expect(shared.canManageMembers).toBe(false);
    expect(shared.canManageCatalogMembers).toBe(true);
    expect(anonymous.canManageCatalogMembers).toBe(false);
    shared.setAccess({ role: "viewer", headers: {} });
    expect(shared.canManageCatalogMembers).toBe(false);
    shared.setAccess({ role: "producer", headers: {}, archived: true });
    expect(shared.canManageCatalogMembers).toBe(false);
  } finally { local.dispose(); shared.dispose(); anonymous.dispose(); }
});
