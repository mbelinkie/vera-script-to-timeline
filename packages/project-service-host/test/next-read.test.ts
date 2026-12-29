import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { createProjectApiHandler } from "@vera/project-documents";
import { extrasDocumentFor, harness } from "../../project-documents/test/helpers.js";
import { createAppearanceSettings } from "../browser/next/highlight-appearance-settings.js";
import { readProject, readProjectSession, readScriptPresenceAccess } from "../browser/next/read-project.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { accountFixture } from "./account-fixture.js";

const origin = "http://127.0.0.1:38429";
const authorization = "Bearer synthetic-next-test";
const siteHeaders = { "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1" };

it("loads only authorized saved metadata and narration through the real project API, without writes", async () => {
  const h = await harness();
  try {
    const projectId = randomUUID();
    const { document } = extrasDocumentFor(projectId);
    await h.service.createProject(h.owner, { projectId, document, title: "Saved fixture", clientRequestId: randomUUID() });
    const before = await h.service.getDocument(projectId, h.owner);
    const api = createProjectApiHandler({ authorization: h.auth, documents: h.service,
      identity: { authenticate: (request) => {
        expect(request.headers.get("authorization")).toBe(authorization);
        return Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" });
      } } });
    const upstream = vi.fn(api);
    const host = createAuthoringHandler(origin, authorization, upstream);
    const session = await host.handle(new Request(origin + "/authoring/session", { method: "POST",
      headers: { ...siteHeaders, "X-VERA-Launch": host.launchCode } }));
    const { sessionProof } = await session!.json() as { sessionProof: string };
    const request = vi.fn<typeof fetch>(async (path, init) => {
      if (typeof path !== "string") throw new Error("Expected a relative URL string");
      expect(init?.method).toBe("GET");
      expect(init?.credentials).toBe("same-origin");
      const headers = new Headers(init?.headers);
      headers.set("Sec-Fetch-Site", "same-origin");
      return (await host.handle(new Request(origin + path, { ...init, headers })))!;
    });
    const loaded = await readProject(projectId, sessionProof, request);
    expect(loaded.project).toEqual(await h.service.getProject(projectId, h.owner));
    expect(loaded.head).toEqual(before);
    expect(loaded.head.document.activeDraft.blocks).toEqual(document.activeDraft.blocks);
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      "/authoring/account", "/authoring/projects/" + projectId, "/authoring/projects/" + projectId + "/document",
    ]);
    expect(upstream.mock.calls.map(([req]) => [req.method, new URL(req.url).pathname])).toEqual([
      ["GET", "/v1/projects/" + projectId], ["GET", "/v1/projects/" + projectId + "/document"],
    ]);
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(before);

    const withHeader = await readProject(projectId, sessionProof, request, { includeHeaderContext: true });
    expect(withHeader.headerContext).toEqual({ mode: "local", role: "producer", memberCount:
      (await h.auth.listActiveProjectMembers(projectId, h.owner)).length });
    expect(withHeader.head).toEqual(before);
    const verified = await readProjectSession(projectId, sessionProof, request, { includeHeaderContext: true });
    expect(verified.actorId).toBe(h.owner.principalId);
    expect(verified.savedProject).not.toHaveProperty("actorId");
    expect(verified.accountAccess).toBeNull();
    expect(request.mock.calls.slice(-2).map(([path]) => path)).toEqual([
      "/authoring/projects/" + projectId + "/access", "/authoring/projects/" + projectId + "/members",
    ]);
    upstream.mockClear();
    await expect(readProject(projectId, "", request)).rejects.toThrow();
    await expect(readProject(projectId, "0".repeat(64), request)).rejects.toThrow();
    for (const path of ["/authoring/projects/" + projectId, "/authoring/projects/" + projectId + "/document"]) {
      expect((await host.handle(new Request(origin + path, { headers: siteHeaders })))?.status).toBe(401);
      expect((await host.handle(new Request(origin + path, { headers: { ...siteHeaders,
        "X-VERA-Session": sessionProof, "Sec-Fetch-Site": "cross-site" } })))?.status).toBe(403);
      expect((await host.handle(new Request(origin + path + "?extra=1", { headers: { ...siteHeaders,
        "X-VERA-Session": sessionProof } })))?.status).toBe(404);
    }
    expect(upstream).not.toHaveBeenCalled();
    await expect(readProject(randomUUID(), sessionProof, request)).rejects.toThrow();
    // The gear uses the verified local enrollment rather than a document writer.
    const { savedProject: gearRead } = await readProjectSession(projectId, sessionProof, request,
      { includeHeaderContext: true, includePictureHeaders: true });
    const controller = createAppearanceSettings({ projectId, role: gearRead.headerContext.role ?? "",
      headers: gearRead.pictureHeaders!, request: async (path, init) => {
        if (typeof path !== "string") throw new Error("Expected a relative URL string");
        const headers = new Headers(init?.headers);
        headers.set("Sec-Fetch-Site", "same-origin");
        headers.set("Origin", origin);
        return (await host.handle(new Request(origin + path, { ...init, headers })))!;
      } });
    await controller.open();
    expect(controller.state().draft).toEqual({ dimPercent: 55, featherPageUnits: 5 });
    expect((await h.service.getSettings(projectId, h.owner)).settingsRevision).toBe(0);
    controller.edit("dimPercent", 70); controller.edit("featherPageUnits", 12);
    await controller.save();
    expect(controller.state()).toMatchObject({ phase: "ready", message: "Saved.",
      current: { revision: 1, value: { dimPercent: 70, featherPageUnits: 12 } } });
    await controller.save(true);
    expect(controller.state()).toMatchObject({ phase: "ready", message: "Defaults restored.",
      current: { revision: 2, stored: null, value: { dimPercent: 55, featherPageUnits: 5 } } });
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(before);
    controller.dispose();
  } finally { await h.db.close(); }
}, 90_000);

it("uses the real account gateway with CSRF and read-only memberships, not a local proof or write lease", async () => {
  const h = await accountFixture();
  try {
    const shell = await fetch(h.origin + "/next/");
    expect(shell.status).toBe(200);
    expect(await shell.text()).toContain('id="next-frame"');
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const accountRequest = (who: string) => vi.fn<typeof fetch>((path, init) => {
      if (typeof path !== "string") throw new Error("Expected a relative URL string");
      expect(init?.method).toBe("GET");
      const headers = new Headers(init?.headers);
      headers.set("Sec-Fetch-Site", "same-origin");
      headers.set("Cookie", h.cookies[who]!);
      expect(headers.has("X-VERA-Session")).toBe(false);
      return fetch(h.origin + path, { ...init, headers });
    });
    await h.addResearcher();
    for (const role of ["viewer", "researcher"] as const) {
      const viewer = accountRequest(role);
      expect((await readProject(h.projectId, "", viewer)).head).toEqual(before);
      expect(viewer.mock.calls.map(([path]) => path)).toEqual([
        "/authoring/account", "/authoring/projects/" + h.projectId, "/authoring/projects/" + h.projectId + "/document",
      ]);
      viewer.mockClear();
      expect((await readProject(h.projectId, "", viewer, { includeHeaderContext: true })).headerContext)
        .toEqual({ mode: "account", role, memberCount: null });
      expect(viewer.mock.calls.map(([path]) => path)).toEqual([
        "/authoring/account", "/authoring/projects/" + h.projectId, "/authoring/projects/" + h.projectId + "/document",
        "/authoring/projects/" + h.projectId + "/access",
      ]);
      const session = await readProjectSession(h.projectId, "", viewer, { includeHeaderContext: true });
      expect(session.accountAccess).toEqual({ actorId: h.actors[role]!.principalId, role, membershipVersion: 1 });
    }
    const owner = accountRequest("owner");
    const verified = await readProjectSession(h.projectId, "", owner, { includeHeaderContext: true });
    expect(verified.savedProject.headerContext).toEqual({ mode: "account", role: "producer", memberCount: 4 });
    expect(verified.accountAccess).toMatchObject({ actorId: h.actors.owner!.principalId, role: "producer",
      membershipVersion: expect.any(Number) as unknown });
    expect(verified.savedProject).not.toHaveProperty("accountAccess");
    await expect(readProject(h.projectId, "0".repeat(64), accountRequest("outsider"))).rejects.toThrow();
    await expect(readProject(h.projectId, "0".repeat(64), accountRequest("missing"))).rejects.toThrow();
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

it("retries once and withholds the code when either project read still refuses the account token", async () => {
  const projectId = randomUUID();
  const path = "/authoring/projects/" + projectId;
  const actorIds = [randomUUID(), randomUUID()];
  let accountReads = 0;
  const request = vi.fn<typeof fetch>((url, options) => {
    const csrf = new Headers(options?.headers).get("X-VERA-CSRF");
    if (url === "/authoring/account") {
      expect(csrf).toBeNull();
      return Promise.resolve(Response.json({
        mode: "account", actorId: actorIds[accountReads], csrfToken: `token-${++accountReads}`,
      }));
    }
    expect(csrf).toBe(`token-${accountReads}`);
    return Promise.resolve(Response.json({
      error: url === path ? "action_not_allowed" : "csrf_required",
    }, { status: 403 }));
  });
  await expect(readProjectSession(projectId, "", request)).rejects.not.toHaveProperty("memberCode");
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/authoring/account", path, path + "/document",
    "/authoring/account", path, path + "/document",
  ]);
});

it("rejects invalid links without requests, malformed receipts and account errors without local fallback", async () => {
  const projectId = randomUUID();
  const request = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ error: "denied" }, { status: 401 })));
  for (const invalid of [null, "", "../account", projectId + "?x=1"]) {
    await expect(readProject(invalid, "a".repeat(64), request)).rejects.toThrow("Invalid project link");
  }
  expect(request).not.toHaveBeenCalled();
  await expect(readProject(projectId, "a".repeat(64), request)).rejects.toThrow();
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/authoring/account"]);

  const localWithoutProof = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ mode: "local" }, { status: 404 })));
  await expect(readProject(projectId, "", localWithoutProof)).rejects.toThrow("enrolled browser");
  expect(localWithoutProof.mock.calls.map(([path]) => path)).toEqual(["/authoring/account"]);

  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const project = { projectId, title: "Synthetic" };
  for (const [metadata, receipt] of [
    [{ ...project, projectId: randomUUID() }, head],
    [project, { ...head, projectId: randomUUID() }],
    [project, { ...head, revision: -1 }],
    [project, { ...head, digest: "bad" }],
    [project, { ...head, document: { ...head.document, projectId: randomUUID() } }],
    [project, { ...head, document: { ...head.document, activeDraft: null } }],
  ]) {
    const malformed = vi.fn<typeof fetch>((path) => {
      if (typeof path !== "string") throw new Error("Expected a relative URL string");
      return Promise.resolve(path === "/authoring/account"
        ? Response.json({ mode: "local" }, { status: 404 })
        : path.endsWith("/document") ? Response.json(receipt) : Response.json({ project: metadata }));
    });
    await expect(readProject(projectId, "a".repeat(64), malformed)).rejects.toThrow("Invalid saved project");
  }
});

it("accepts only four verified roles and never reads a roster for read-only members", async () => {
  const projectId = randomUUID(), actorId = randomUUID(), otherId = randomUUID();
  const project = { projectId, title: "Synthetic" };
  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  for (const role of ["producer", "editor", "researcher", "viewer", "owner", "administrator", "Researcher", null]) {
    const access = { actorId, role, membershipVersion: 3 };
    const request = vi.fn<typeof fetch>((path, init) => {
      expect(init?.method).toBe("GET");
      if (typeof path !== "string") throw new Error("Expected a relative URL string");
      if (path === "/authoring/account") return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: "synthetic" }));
      expect(new Headers(init?.headers).get("X-VERA-CSRF")).toBe("synthetic");
      if (path.endsWith("/access")) return Promise.resolve(Response.json(access));
      if (path.endsWith("/members")) return Promise.resolve(Response.json({
        projectId, members: [access, { actorId: otherId, role: "researcher", membershipVersion: 1 }],
      }));
      return Promise.resolve(path.endsWith("/document") ? Response.json(head) : Response.json({ project }));
    });
    const valid = ["producer", "editor", "researcher", "viewer"].includes(role ?? "");
    const result = await readProjectSession(projectId, "", request, { includeHeaderContext: true });
    expect(result.savedProject.headerContext).toEqual({ mode: "account", role: valid ? role : null,
      memberCount: role === "producer" ? 2 : null });
    expect(result.savedProject.head).toEqual(head);
    expect(result.actorId).toBe(valid ? actorId : null);
    expect(result.membershipVersion).toBe(valid ? 3 : null);
    expect(result.accountAccess).toEqual(valid ? access : null);
    expect(request.mock.calls.some(([path]) => typeof path === "string" && path.endsWith("/members"))).toBe(role === "producer");
    expect(await readScriptPresenceAccess(projectId, actorId, request)).toEqual(valid
      ? { projectId, ...access, csrfToken: "synthetic" } : null);
  }
});

it("keeps optional header context fail-closed on malformed, foreign or refused access and roster replies", async () => {
  const projectId = randomUUID();
  const actorId = randomUUID();
  const access = { actorId, role: "producer", membershipVersion: 1 };
  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const project = { projectId, title: "Synthetic" };
  for (const reply of [
    Response.json({ ...access, actorId: randomUUID() }),
    Response.json({ ...access, role: "administrator" }),
    Response.json({ ...access, role: "researcher", actorId: randomUUID() }),
    Response.json({ ...access, role: "researcher", membershipVersion: 0 }),
    Response.json(access, { status: 403 }),
    Response.json(null),
  ]) {
    const request = vi.fn<typeof fetch>((path) => {
      if (typeof path !== "string") throw new Error("Expected a relative URL string");
      if (path === "/authoring/account") return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: "synthetic" }));
      if (path.endsWith("/access")) return Promise.resolve(reply);
      if (path.endsWith("/members")) throw new Error("Must not read roster");
      return Promise.resolve(path.endsWith("/document") ? Response.json(head) : Response.json({ project }));
    });
    const loaded = await readProject(projectId, "", request, { includeHeaderContext: true });
    expect(loaded.headerContext).toEqual({ mode: "account", role: null, memberCount: null });

    expect(loaded.head).toEqual(head);
    expect(request.mock.calls.some(([path]) => typeof path === "string" && path.endsWith("/members"))).toBe(false);
  }
  for (const reply of [
    Response.json({ projectId: randomUUID(), members: [access] }),
    Response.json({ projectId, members: [access, access] }),
    Response.json({ projectId, members: [{ ...access, membershipVersion: 2 }] }),
    Response.json({ projectId, members: [access, null] }),
    Response.json({}, { status: 403 }),
  ]) {
    const request = vi.fn<typeof fetch>((path) => {
      if (typeof path !== "string") throw new Error("Expected a relative URL string");
      if (path === "/authoring/account") return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: "synthetic" }));
      if (path.endsWith("/access")) return Promise.resolve(Response.json(access));
      if (path.endsWith("/members")) return Promise.resolve(reply);
      return Promise.resolve(path.endsWith("/document") ? Response.json(head) : Response.json({ project }));
    });
    expect((await readProject(projectId, "", request, { includeHeaderContext: true })).headerContext)
      .toEqual({ mode: "account", role: "producer", memberCount: null });
  }
});

it("provides a separate verified GET capability without adding it to the saved receipt", async () => {
  const projectId = randomUUID();
  const path = "/authoring/projects/" + projectId;
  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  for (const mode of ["account", "local"]) {
    const request = vi.fn<typeof fetch>((url, init) => {
      expect(init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error" });
      const headers = new Headers(init?.headers);
      if (url === "/authoring/account") return Promise.resolve(mode === "local"
        ? Response.json({ mode }, { status: 404 })
        : Response.json({ mode, csrfToken: "synthetic-token" }));
      expect(headers.get("X-VERA-Session")).toBe(mode === "local" ? "a".repeat(64) : null);
      expect(headers.get("X-VERA-CSRF")).toBe(mode === "account" ? "synthetic-token" : null);
      if (url === path + "/document") return Promise.resolve(Response.json(head));
      if (url === path) return Promise.resolve(Response.json({ project: { projectId, title: "Synthetic" } }));
      if (url === path + "/access") return Promise.resolve(Response.json({}, { status: 403 }));
      throw new Error("Unexpected GET");
    });
    const { savedProject, get } = await readProjectSession(projectId, "a".repeat(64), request);
    expect(savedProject.head).toEqual(head);
    expect(Object.keys(savedProject).sort()).toEqual(["head", "project"]);
    expect((await get(path + "/access")).status).toBe(403);
    await expect(get("/other")).rejects.toThrow("Expected an authoring read path");
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/authoring/account", path, path + "/document", path + "/access"]);
  }
});

it("allows the count-only catalog read a bounded longer timeout without changing the core default", async () => {
  const projectId = randomUUID();
  const projectPath = "/authoring/projects/" + projectId;
  const head = { projectId, revision: 0, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const request = vi.fn<typeof fetch>((path) => {
    if (typeof path !== "string") throw new Error("Expected a relative URL string");
    if (path === "/authoring/account") return Promise.resolve(Response.json({ mode: "local" }, { status: 404 }));
    if (path === projectPath) return Promise.resolve(Response.json({ project: { projectId, title: "Synthetic" } }));
    if (path === projectPath + "/document") return Promise.resolve(Response.json(head));
    if (path === `/authoring/research/${projectId}/library-counts`) return Promise.resolve(Response.json({ quotes: 0, clips: 0 }));
    throw new Error("Unexpected GET: " + path);
  });
  const timeout = vi.spyOn(AbortSignal, "timeout");
  try {
    const { get } = await readProjectSession(projectId, "a".repeat(64), request);
    await get(`/authoring/research/${projectId}/library-counts`, { timeoutMs: 60_000 });
    expect(timeout).toHaveBeenCalledWith(12_000);
    expect(timeout).toHaveBeenCalledWith(60_000);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
      method: "GET", cache: "no-store", redirect: "error",
    });
    expect(request.mock.calls.at(-1)?.[1]?.signal).toBeInstanceOf(AbortSignal);
    await expect(get(`/authoring/research/${projectId}/library-counts`, { timeoutMs: 60_001 }))
      .rejects.toThrow("Invalid authoring read timeout");
  } finally { timeout.mockRestore(); }
});

it("keeps the core reader free of region-specific options and region modules (#1337)", async () => {
  const source = await readFile(new URL("../browser/next/read-project.js", import.meta.url), "utf8");
  const declaration = await readFile(new URL("../browser/next/read-project.d.ts", import.meta.url), "utf8");
  // The only options the core reader accepts are the core header and picture-header reads.
  const destructured = /export async function readProjectSession\([^)]*?\{([^}]*)\}\s*=\s*\{\}\)/u.exec(source)?.[1];
  expect(destructured?.split(",").map(option => option.split("=")[0]?.trim()).filter(Boolean))
    .toEqual(["includeHeaderContext", "includePictureHeaders"]);
  expect(/type ReadOptions = \{([^}]*)\}/u.exec(declaration)?.[1]?.split(";").map(option => option.split("?")[0]?.trim()).filter(Boolean))
    .toEqual(["includeHeaderContext", "includePictureHeaders"]);
  // Regions own their reads: no region module is imported, statically or lazily, by the core reader.
  expect(source).not.toMatch(/\bimport\b[^;]*["']\.\/z\d/u);
  expect(source + declaration).not.toMatch(/include(?:Comment|Library)|libraryFootage|libraryStatus|commentView|commentPanelView/u);
});

it("account settings PATCH is producer-only without a document lease, with CSRF and selected-key conflict protection", async () => {
  const h = await accountFixture();
  try {
    const path = "/authoring/projects/" + h.projectId + "/settings";
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const custom = { dimPercent: 70, featherPageUnits: 12 };
    const patch = (baseSettingsRevision: number, setting: string, value: unknown, who = "owner", headers = {}) =>
      h.request(path, who, { method: "PATCH", headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ baseSettingsRevision, setting, value, clientMutationId: randomUUID() }) });
    expect((await h.request(path, "viewer")).status).toBe(200);
    expect((await patch(0, "highlightAppearance", custom, "editor")).status).toBe(403);
    expect((await patch(0, "highlightAppearance", custom, "viewer")).status).toBe(403);
    expect((await patch(0, "highlightAppearance", custom, "owner", { "x-vera-csrf": "wrong" })).status).toBe(403);
    expect((await patch(0, "highlightAppearance", custom, "owner", { origin: "https://wrong.test" })).status).toBe(403);
    expect((await h.documents.getSettings(h.projectId, h.actors.owner!)).settingsRevision).toBe(0);
    expect((await patch(0, "highlightAppearance", custom)).status).toBe(200);
    expect((await patch(0, "hideEncodedBars", true)).status).toBe(200);
    expect((await patch(0, "highlightAppearance", null)).status).toBe(409);
    const view: unknown = await (await h.request(path)).json();
    expect(view).toMatchObject({ settingsRevision: 2, settings: { highlightAppearance: custom, hideEncodedBars: true },
      effective: { highlightAppearance: custom } });
    expect((await patch(2, "highlightAppearance", null)).status).toBe(200);
    const reset: unknown = await (await h.request(path)).json();
    expect(reset).toMatchObject({ settingsRevision: 3, settings: { hideEncodedBars: true },
      effective: { highlightAppearance: { dimPercent: 55, featherPageUnits: 5 } } });
    expect(reset).not.toHaveProperty("settings.highlightAppearance");
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    const documentWrite = await h.request(path.replace("/settings", "/document"), "owner", { method: "PUT",
      headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(documentWrite.status).toBe(403);
  } finally { await h.stop(); }
}, 90_000);

it("refreshes only the verified same-actor Script presence receipt", async () => {
  const projectId = randomUUID(), actorId = randomUUID();
  const controller = new AbortController();
  const request = vi.fn<typeof fetch>((path) => Promise.resolve(Response.json(path === "/authoring/account"
    ? { mode: "account", actorId, csrfToken: "fresh" }
    : { actorId, role: "viewer", membershipVersion: 2 })));
  expect(await readScriptPresenceAccess(projectId, actorId, request, controller.signal)).toEqual({
    projectId, actorId, role: "viewer", membershipVersion: 2, csrfToken: "fresh",
  });
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "/authoring/account", `/authoring/projects/${projectId}/access`,
  ]);
  for (const [index, [, init]] of request.mock.calls.entries()) {
    expect(init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error" });
    const headers = new Headers(init?.headers);
    expect(headers.get("X-VERA-Authoring")).toBe("1");
    expect(headers.get("X-VERA-CSRF")).toBe(index === 0 ? null : "fresh");
    expect(headers.get("X-VERA-Session")).toBeNull();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  }
  controller.abort();
  expect(request.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
});

it("preserves the verified Researcher admission stamp and rejects missing or malformed catalog stamps", async () => {
  const projectId = randomUUID(), actorId = randomUUID();
  const account = { mode: "account", actorId, csrfToken: "fresh", membershipManagedByCatalog: true };
  const member = { actorId, role: "researcher", membershipVersion: 2 };
  const request = (stamp: unknown) => vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(account))
    .mockResolvedValueOnce(Response.json({ ...member, admissionGeneration: stamp }));
  expect(await readScriptPresenceAccess(projectId, actorId, request("0"))).toEqual({
    projectId, ...member, admissionGeneration: "0", csrfToken: "fresh",
  });
  for (const stamp of [undefined, null, 0, "-1", "01", "9223372036854775808"]) {
    expect(await readScriptPresenceAccess(projectId, actorId, request(stamp))).toBeNull();
  }
});

it.each(["account", "access"] as const)("retries a transient Script presence %s 503 with a fresh account read", async stage => {
  const projectId = randomUUID(), actorId = randomUUID();
  let accounts = 0, accesses = 0;
  const request = vi.fn<typeof fetch>((path, init) => {
    if (path === "/authoring/account") {
      accounts += 1;
      if (stage === "account" && accounts === 1) return Promise.resolve(new Response(null, { status: 503 }));
      return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: `token-${accounts}` }));
    }
    accesses += 1;
    expect(new Headers(init?.headers).get("X-VERA-CSRF")).toBe(`token-${accounts}`);
    if (stage === "access" && accesses === 1) return Promise.resolve(new Response(null, { status: 503 }));
    return Promise.resolve(Response.json({ actorId, role: "viewer", membershipVersion: 2 }));
  });
  expect(await readScriptPresenceAccess(projectId, actorId, request)).toEqual({
    projectId, actorId, role: "viewer", membershipVersion: 2, csrfToken: "token-2",
  });
  expect(accounts).toBe(2);
  expect(accesses).toBe(stage === "account" ? 1 : 2);
});

it.each(["account", "access"] as const)("retries a Script presence network failure at %s", async stage => {
  const projectId = randomUUID(), actorId = randomUUID();
  let accounts = 0, accesses = 0;
  const request = vi.fn<typeof fetch>(path => {
    if (path === "/authoring/account") {
      accounts += 1;
      if (stage === "account" && accounts === 1) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: `token-${accounts}` }));
    }
    accesses += 1;
    if (stage === "access" && accesses === 1) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(Response.json({ actorId, role: "viewer", membershipVersion: 2 }));
  });
  expect(await readScriptPresenceAccess(projectId, actorId, request)).toMatchObject({
    role: "viewer", membershipVersion: 2, csrfToken: "token-2",
  });
  expect(accounts).toBe(2);
  expect(accesses).toBe(stage === "account" ? 1 : 2);
});

it("uses serial capped backoff for repeated Script presence failures", async () => {
  vi.useFakeTimers();
  try {
    const projectId = randomUUID(), actorId = randomUUID();
    let accounts = 0;
    const request = vi.fn<typeof fetch>(path => {
      if (path === "/authoring/account") {
        if (++accounts <= 6) return Promise.resolve(new Response(null, { status: 503 }));
        return Promise.resolve(Response.json({ mode: "account", actorId, csrfToken: "fresh" }));
      }
      return Promise.resolve(Response.json({ actorId, role: "viewer", membershipVersion: 2 }));
    });
    const pending = readScriptPresenceAccess(projectId, actorId, request);
    await vi.advanceTimersByTimeAsync(0);
    for (const [index, delay] of [250, 500, 1000, 2000, 4000, 4000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(accounts).toBe(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(accounts).toBe(index + 2);
    }
    expect(await pending).toMatchObject({ role: "viewer", membershipVersion: 2 });
    expect(request).toHaveBeenCalledTimes(8);
  } finally { vi.useRealTimers(); }
});

it("cancels Script presence backoff without issuing a further request", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const pending = readScriptPresenceAccess(randomUUID(), randomUUID(), request, controller.signal);
    const aborted = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    controller.abort();
    await aborted;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(request).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it.each([401, 403])("stops Script presence refresh on %s after a transient failure", async status => {
  const projectId = randomUUID(), actorId = randomUUID();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ mode: "account", actorId, csrfToken: "first" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ mode: "account", actorId, csrfToken: "second" }))
    .mockResolvedValueOnce(new Response(null, { status }));
  expect(await readScriptPresenceAccess(projectId, actorId, request)).toBeNull();
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "/authoring/account", `/authoring/projects/${projectId}/access`,
    "/authoring/account", `/authoring/projects/${projectId}/access`,
  ]);
  expect(new Headers(request.mock.calls[3]?.[1]?.headers).get("X-VERA-CSRF")).toBe("second");
});

it("does not refresh Script presence with invalid identifiers or an invalid account", async () => {
  const projectId = randomUUID(), actorId = randomUUID();
  const valid = { mode: "account", actorId, csrfToken: "fresh" };
  const request = vi.fn<typeof fetch>();
  expect(await readScriptPresenceAccess("invalid", actorId, request)).toBeNull();
  expect(await readScriptPresenceAccess(projectId, "invalid", request)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  for (const response of [
    Response.json(valid, { status: 401 }),
    Response.json({ mode: "local" }, { status: 404 }),
    Response.json({ ...valid, mode: "local" }),
    Response.json({ ...valid, actorId: randomUUID() }),
    Response.json({ ...valid, scriptPresence: false }),
    Response.json({ ...valid, csrfToken: "" }),
    Response.json({ ...valid, csrfToken: " " }),
    Response.json({ ...valid, csrfToken: null }),
    Response.json(null),
  ]) {
    request.mockReset().mockResolvedValueOnce(response);
    expect(await readScriptPresenceAccess(projectId, actorId, request)).toBeNull();
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/authoring/account"]);
  }
});

it("rejects denied or malformed Script presence membership receipts", async () => {
  const projectId = randomUUID(), actorId = randomUUID();
  const member = { actorId, role: "editor", membershipVersion: 2 };
  for (const response of [
    Response.json(member, { status: 403 }),
    Response.json(member, { status: 409 }),
    Response.json({ ...member, actorId: randomUUID() }),
    Response.json({ ...member, role: "owner" }),
    Response.json({ ...member, role: null }),
    Response.json({ ...member, membershipVersion: 0 }),
    Response.json({ ...member, membershipVersion: 1.5 }),
    Response.json({ ...member, membershipVersion: Number.MAX_SAFE_INTEGER + 1 }),
    Response.json({ ...member, membershipVersion: "2" }),
    Response.json(null),
  ]) {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ mode: "account", actorId, csrfToken: "fresh" }))
      .mockResolvedValueOnce(response);
    expect(await readScriptPresenceAccess(projectId, actorId, request)).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  }
});

it("aborts Script presence refresh before issuing any request", async () => {
  const controller = new AbortController();
  controller.abort();
  const request = vi.fn<typeof fetch>();
  await expect(readScriptPresenceAccess(randomUUID(), randomUUID(), request, controller.signal))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(request).not.toHaveBeenCalled();
});

it("discards a late account response or late membership body after abort", async () => {
  const projectId = randomUUID(), actorId = randomUUID();
  for (const stage of ["account", "membership"] as const) {
    const controller = new AbortController();
    let release!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    const identity = Response.json({ mode: "account", actorId, csrfToken: "fresh" });
    const member = Response.json({ actorId, role: "viewer", membershipVersion: 2 });
    const request = vi.fn<typeof fetch>().mockImplementation(path => {
      if (path === "/authoring/account") return stage === "account" ? delayed : Promise.resolve(identity);
      return delayed;
    });
    const pending = readScriptPresenceAccess(projectId, actorId, request, controller.signal);
    await expect.poll(() => request.mock.calls.length).toBe(stage === "account" ? 1 : 2);
    controller.abort();
    release(stage === "account" ? identity : member);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledTimes(stage === "account" ? 1 : 2);
  }

  const controller = new AbortController();
  let finishBody!: (value: unknown) => void;
  const body = new Promise<unknown>(resolve => { finishBody = resolve; });
  const json = vi.fn(() => body);
  const access = new Response();
  Object.defineProperty(access, "json", { value: json });
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ mode: "account", actorId, csrfToken: "fresh" }))
    .mockResolvedValueOnce(access);
  const pending = readScriptPresenceAccess(projectId, actorId, request, controller.signal);
  await expect.poll(() => json.mock.calls.length).toBe(1);
  controller.abort();
  finishBody({ actorId, role: "viewer", membershipVersion: 2 });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
