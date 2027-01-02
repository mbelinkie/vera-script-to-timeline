import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PreviewRefusal, PREVIEW_ROUTE, type ScriptPreviewPort } from "../src/script-preview-http.js";
import { previewKey } from "../src/script-preview-media.js";
import { createProjectApiHandler, MAX_PROJECT_API_BODY_BYTES } from "@vera/project-documents";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { harness, initialProject } from "../../project-documents/test/helpers.js";
import { createAccountAuthoringHandler, type BrowserAccountPort, type AccountMode } from "../src/account-session.js";

const origin = "https://authoring.synthetic.test";
const csrfFor = (subject: string) => `csrf-${subject}-`.padEnd(64, "x");
const csrf = csrfFor("owner");
const project = initialProject();
const path = `/authoring/projects/${project.projectId}/document`;
const bearer = (subject: string) => `Bearer synthetic-${subject}`;
type Session = NonNullable<Awaited<ReturnType<BrowserAccountPort["session"]>>>;

// Only the cookie adapter and verified identity are synthetic; membership, leases,
// document storage, and API dispatch use the existing disposable in-memory harness.
let h: Awaited<ReturnType<typeof harness>>;
let gateway: ReturnType<typeof createAccountAuthoringHandler>;
let sessions: Map<string, Session>;
let tokens: Map<string, string>;
let seenIdentity: Array<string | null>;
let forwarded: Array<{ method: string; path: string; authorization: string | null; cookie: string | null }>;
let mode: AccountMode;
let api: ReturnType<typeof createProjectApiHandler>;
let forwardedBodies: unknown[];
const forward = async (req: Request) => {
  forwarded.push({ method: req.method, path: new URL(req.url).pathname,
    authorization: req.headers.get("authorization"), cookie: req.headers.get("cookie") });
  if (req.body) forwardedBodies.push(await req.clone().json() as unknown);
  return await api(req);
};

function request(route = path, who = "owner", init: RequestInit = {}) {
  const headers = new Headers({ cookie: `session=${who}`, "sec-fetch-site": "same-origin",
    "x-vera-authoring": "1", origin, "x-vera-csrf": csrfFor(who) });
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  return new Request(origin + route, { ...init, headers });
}
async function response(req: Request) {
  const result = await gateway.handle(req);
  expect(result).toBeDefined();
  expect(result!.headers.get("cache-control")).toBe("no-store");
  expect(result!.headers.get("referrer-policy")).toBe("no-referrer");
  return result!;
}
async function refusal(req: Request, status: number, error: string) {
  const result = await response(req);
  expect(result.status).toBe(status);
  expect(await result.json()).toEqual({ error });
}

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
beforeAll(async () => {
  h = await harness();
  await h.service.createProject(h.owner, project);
  await h.auth.changeMembership(project.projectId, h.owner, h.editor.principalId, "editor");
  await h.auth.changeMembership(project.projectId, h.owner, h.viewer.principalId, "viewer");
});
afterAll(async () => { await h?.db.close(); });
beforeEach(() => {
  const people = ["owner", "editor", "viewer", "outsider"];
  tokens = new Map(people.map((who) => [bearer(who), who]));
  sessions = new Map(people.map((who) => [`session=${who}`, { sessionId: `id-${who}`, authorization: bearer(who), csrfToken: csrfFor(who) }]));
  seenIdentity = [];
  forwarded = [];
  forwardedBodies = [];
  mode = {
    identity: { authenticate: (req) => {
      const authorization = req.headers.get("authorization");
      seenIdentity.push(authorization);
      const subject = tokens.get(authorization ?? "");
      return subject ? Promise.resolve({ issuer: "https://trusted.suite.test", subject }) : Promise.reject(new Error("expired synthetic bearer"));
    } },
    sessions: {
      session: (req) => Promise.resolve(sessions.get((req.headers.get("cookie") ?? "").split(";").map(cookie => cookie.trim()).find(cookie => cookie.startsWith("session=")) ?? "") ?? null),
      signIn: () => Promise.resolve(Response.json({ signedIn: true })),
      signOut: () => Promise.resolve(Response.json({ signedOut: true })),
    },
  };
  api = createProjectApiHandler({ identity: mode.identity, authorization: h.auth, documents: h.service });
  gateway = createAccountAuthoringHandler(origin, mode, h.auth, forward);
});

describe("direct account authoring gateway", () => {
  it("#2569 admits only configured account preview reads and keeps native bytes and handles account-bound", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-account-preview-"));
    const bytes = Buffer.alloc(200, 37), file = join(dir, "clip.mp4");
    const source = { kind: "clip" as const, mime: "video/mp4", proof: {}, original: { path: file, sizeBytes: bytes.length,
      contentHash: "sha256:" + createHash("sha256").update(bytes).digest("hex") } };
    const saved = await h.service.getDocument(project.projectId, h.owner);
    const payloadId = randomUUID();
    const body = { action: "prepare", timelineProjectId: project.projectId, expectedRevision: saved.revision,
      expectedDigest: saved.digest, expectedRowEditRevision: saved.document.rowEditRevision ?? 0, payloadId, distanceFrames: 0 };
    const post = (who: string, input: unknown = body, headers: Record<string, string> = {}) => request(PREVIEW_ROUTE, who, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(input),
    });
    await writeFile(file, bytes);
    await refusal(post("owner"), 404, "preview_unconfigured");
    let stale = false;
    gateway = createAccountAuthoringHandler(origin, mode, h.auth, forward, undefined, principal => ({
      authorizeTimelineProject: async (projectId, action = "view_document") => { await h.auth.authorizeRequest(projectId, principal, action); },
      scriptPreview: (authorization): ScriptPreviewPort => ({
        projectId: project.projectId,
        async verify(basis) {
          expect(authorization).toBe(bearer(principal.principalId === h.owner.principalId ? "owner" : principal.principalId === h.viewer.principalId ? "viewer" : "outsider"));
          try { await h.auth.authorizeRequest(project.projectId, principal, "view_document"); }
          catch { throw new PreviewRefusal(403, "preview_access_unavailable"); }
          if (stale || basis.expectedDigest !== saved.digest) throw new PreviewRefusal(409, "preview_document_changed");
          if (basis.payloadId !== payloadId) throw new PreviewRefusal(404, "preview_occurrence_unavailable");
          return source;
        },
        lookup: () => Promise.resolve({ key: previewKey(source), artifacts: {} }),
        prepare: () => Promise.resolve({ key: previewKey(source), artifacts: {} }),
        lease: () => Promise.resolve({ artifact: source.original, release: () => Promise.resolve() }),
      }),
    }));
    try {
      await refusal(post("absent"), 401, "authentication_required");
      await refusal(post("owner", body, { "x-vera-csrf": "wrong" }), 403, "csrf_required");
      await refusal(post("owner", body, { origin: "https://evil.synthetic.test" }), 403, "same_origin_required");
      await refusal(post("outsider"), 403, "preview_access_unavailable");
      await refusal(post("owner", { ...body, expectedDigest: "sha256:" + "0".repeat(64) }), 409, "preview_document_changed");
      await refusal(post("owner", { ...body, payloadId: randomUUID() }), 404, "preview_occurrence_unavailable");
      const prepared = await response(post("owner"));
      expect(prepared.status).toBe(200);
      const cookie = prepared.headers.get("set-cookie")!.split(";")[0]!;
      const handle = await prepared.json() as { handle: string; originalUrl: string };
      const viewer = await response(post("viewer"));
      expect(viewer.status).toBe(200);
      const describe = { action: "describe", handle: handle.handle };
      await refusal(post("viewer", describe, { cookie: "session=viewer; " + cookie }), 404, "preview_not_found");
      const native = (who: string, headers: Record<string, string> = {}) => new Request(origin + handle.originalUrl, { headers: {
        cookie: `session=${who}; ${cookie}`, "sec-fetch-site": "same-origin", "sec-fetch-dest": "video", range: "bytes=0-15", ...headers,
      } });
      const range = await response(native("owner"));
      expect(range.status).toBe(206);
      expect(Buffer.from(await range.arrayBuffer())).toEqual(bytes.subarray(0, 16));
      await refusal(native("viewer"), 404, "preview_not_found");
      await refusal(native("owner", { cookie: "session=owner" }), 404, "preview_not_found");
      await refusal(native("owner", { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" }), 403, "same_origin_required");
      await refusal(native("absent"), 401, "authentication_required");
      await refusal(native("owner", { "sec-fetch-site": "cross-site" }), 403, "same_origin_required");
      stale = true;
      await refusal(native("owner"), 409, "preview_document_changed");
      stale = false;
      gateway.endSession("id-owner");
      await refusal(native("owner"), 404, "preview_not_found");
      expect(await h.service.getDocument(project.projectId, h.owner)).toEqual(saved);
      expect(forwarded).toEqual([]);
    } finally { gateway.closePreview(); await rm(dir, { recursive: true, force: true }); }
  });

  it("refuses a missing session before identity or project dispatch, even with a valid forged bearer", async () => {
    await refusal(request(path, "absent", { headers: { authorization: bearer("owner"), "x-vera-session": "qa-proof" } }), 401, "authentication_required");
    expect(seenIdentity).toEqual([]);
    expect(forwarded).toEqual([]);
  });

  it("refuses expired cookie and independently expired bearer without forwarding", async () => {
    sessions.delete("session=owner");
    await refusal(request(), 401, "authentication_required");
    expect(seenIdentity).toEqual([]);
    sessions.set("session=owner", { sessionId: "id-owner", authorization: bearer("owner"), csrfToken: csrf });
    tokens.delete(bearer("owner"));
    await refusal(request(path, "owner", { headers: { authorization: bearer("editor") } }), 401, "authentication_required");
    expect(seenIdentity).toEqual([bearer("owner")]);
    expect(forwarded).toEqual([]);
  });

  it("uses only the server bearer for introspection and actual saved document reads", async () => {
    const account = await response(request("/authoring/account", "owner", { headers: { authorization: bearer("outsider") } }));
    expect(account.status).toBe(200);
    expect(await account.json()).toEqual({ mode: "account", actorId: h.owner.principalId, csrfToken: csrf });
    expect(forwarded).toEqual([]);
    const saved = await h.service.getDocument(project.projectId, h.owner);
    const read = await response(request(path, "viewer", { headers: { authorization: bearer("owner") } }));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(saved);
    expect(forwarded).toEqual([{ method: "GET", path: `/v1/projects/${project.projectId}/document`, authorization: bearer("viewer"), cookie: null }]);
    expect(seenIdentity).toEqual([bearer("owner"), bearer("viewer"), bearer("viewer")]);
  });

  it("denies a valid outsider using real project membership even with a forged member bearer", async () => {
    await refusal(request(path, "outsider", { headers: { authorization: bearer("owner") } }), 403, "action_not_allowed");
    expect(forwarded).toEqual([{ method: "GET", path: `/v1/projects/${project.projectId}/document`, authorization: bearer("outsider"), cookie: null }]);
    expect(seenIdentity).toEqual([bearer("outsider"), bearer("outsider")]);
  });

  it("loads signed-in Library counts through the plain saved-head port", async () => {
    const saved = await h.service.getDocument(project.projectId, h.owner);
    const catalog = {
      projects: () => Promise.resolve([{ id: project.projectId, name: "Synthetic catalog" }]),
      clips: () => Promise.resolve([]),
      clip: () => Promise.reject(new Error("Unexpected clip read")),
      quotes: () => Promise.resolve({ quotes: [], nextOffset: null }),
      quotePicture: () => Promise.resolve(null),
      quoteThumbnail: () => Promise.resolve(null),
      retainedQuotePicture: () => Promise.resolve(null),
    };
    const authorizeTimelineProject = async (projectId: string) => {
      await h.auth.authorizeRequest(projectId, h.viewer, "view_document");
    };
    const savedHead = vi.fn((req: Request) => api(req));
    gateway = createAccountAuthoringHandler(origin, mode, h.auth, forward, undefined,
      () => ({ authorizeTimelineProject, research: { catalog, authorizeTimelineProject } }),
      undefined, undefined, savedHead);
    const counts = await response(request(`/authoring/research/${project.projectId}/library-counts`, "viewer"));
    expect(counts.status).toBe(200);
    expect(await counts.json()).toEqual({ clips: 0, quotes: 0 });
    expect(savedHead).toHaveBeenCalledTimes(2);
    expect(savedHead.mock.calls[0]![0].headers.get("authorization")).toBe(bearer("viewer"));
    expect(forwarded).toEqual([]);
    expect(await h.service.getDocument(project.projectId, h.owner)).toEqual(saved);
  });

  it("fails closed for malformed trusted session and absent provider", async () => {
    for (const change of [{ sessionId: "" }, { authorization: "invalid" }, { csrfToken: "short" }]) {
      sessions.set("session=owner", { sessionId: "id-owner", authorization: bearer("owner"), csrfToken: csrf, ...change });
      await refusal(request(), 503, "authorization_unavailable");
    }
    gateway = createAccountAuthoringHandler(origin, { identity: mode.identity }, h.auth, forward);
    const result = await response(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ mode: "account", error: "account_provider_unavailable" });
    expect(seenIdentity).toEqual([]);
    expect(forwarded).toEqual([]);
  });

  it("requires exact origin, fetch metadata, custom header and CSRF independently", async () => {
    const invalidHeaders: Record<string, string>[] = [
      { origin: "https://evil.synthetic.test" }, { "sec-fetch-site": "same-site" }, { "x-vera-authoring": "0" },
    ];
    for (const headers of invalidHeaders) {
      await refusal(request(path, "owner", { headers }), 403, "same_origin_required");
    }
    const wrongUrl = new Request("https://other.synthetic.test" + path, { headers: request().headers });
    await refusal(wrongUrl, 403, "same_origin_required");
    expect(seenIdentity).toEqual([]);
    for (const value of ["", "b".repeat(64), csrfFor("viewer")]) {
      await refusal(request(path, "owner", { headers: { "x-vera-csrf": value } }), 403, "csrf_required");
    }
    const noOrigin = request(path, "owner", { method: "PUT", body: "{}" });
    noOrigin.headers.delete("origin");
    await refusal(noOrigin, 403, "same_origin_required");
    expect(forwarded).toEqual([]);
  });

  it("rebuilds a cached handler when the same session ID rotates bearer and CSRF", async () => {
    expect((await response(request())).status).toBe(200);
    const rotated = "Bearer synthetic-rotated";
    const rotatedCsrf = "z".repeat(64);
    // Keep the old bearer valid, so a stale handler cannot hide behind a 401.
    tokens.set(rotated, "editor");
    sessions.set("session=owner", { sessionId: "id-owner", authorization: rotated, csrfToken: rotatedCsrf });
    await refusal(request(), 403, "csrf_required");
    const read = await response(request(path, "owner", { headers: { "x-vera-csrf": rotatedCsrf } }));
    expect(read.status).toBe(200);
    expect(forwarded.map((entry) => entry.authorization)).toEqual([bearer("owner"), rotated]);
    expect(seenIdentity.slice(-2)).toEqual([rotated, rotated]);
    tokens.delete(rotated);
    await refusal(request(path, "owner", { headers: { "x-vera-csrf": rotatedCsrf } }), 401, "authentication_required");
    expect(forwarded).toHaveLength(2);
  });

  it("large-body admission checks headers and verified session but does not authorize an edit", async () => {
    const before = await h.service.getDocument(project.projectId, h.owner);
    const large = (who = "owner", headers: Record<string, string> = {}) => request(path, who, {
      method: "PUT", body: "{}" + " ".repeat(MAX_PROJECT_API_BODY_BYTES),
      headers: { "content-type": "application/json", ...headers },
    });
    for (const req of [large("absent"), large("owner", { "x-vera-csrf": "b".repeat(64) }), large("owner", { origin: "https://evil.synthetic.test" })]) {
      expect(await gateway.canReadLargeBody(req)).toBe(false);
      expect(req.bodyUsed).toBe(false);
    }
    const admitted = large("viewer");
    expect(await gateway.canReadLargeBody(admitted)).toBe(true);
    expect(admitted.bodyUsed).toBe(false);
    await refusal(admitted, 403, "write_session_required");
    tokens.delete(bearer("owner"));
    expect(await gateway.canReadLargeBody(large())).toBe(false);
    expect(forwarded).toEqual([]);
    expect(await h.service.getDocument(project.projectId, h.owner)).toEqual(before);
  });

  it("requires a current edit lease and live head before forwarding document mutations", async () => {
    const before = await h.service.getDocument(project.projectId, h.owner);
    const lease = await h.auth.openWriteSession(project.projectId, h.editor);
    const put = (who: string, writeSessionId?: string, liveHead?: unknown) => request(path, who, {
      method: "PUT", headers: { "content-type": "application/json", ...(writeSessionId ? { "x-vera-write-session": writeSessionId } : {}) },
      body: JSON.stringify({ expectedRevision: before.revision, document: before.document, clientMutationId: randomUUID(),
        ...(liveHead ? { liveHead } : {}) }),
    });
    await refusal(put("editor"), 403, "write_session_required");
    await refusal(put("editor", randomUUID()), 403, "action_not_allowed");
    await refusal(put("viewer", lease), 403, "action_not_allowed");
    await refusal(put("editor", lease), 409, "live_head_required");
    await refusal(put("outsider", lease, { digest: before.digest, liveSequence: 0 }), 403, "action_not_allowed");
    expect(forwarded).toEqual([]);
    expect(await h.service.getDocument(project.projectId, h.owner)).toEqual(before);
    // A valid transport lease must replace an untrusted lease inside the body.
    // The real API has no saved-head guard mounted in this fixture, so it
    // deliberately refuses rather than writing to the live document.
    const body = { expectedRevision: before.revision, document: before.document,
      clientMutationId: randomUUID(), writeSessionId: randomUUID(),
      liveHead: { digest: before.digest, liveSequence: 0 } };
    const guarded = await response(request(path, "editor", { method: "PUT", headers: {
      "content-type": "application/json", "x-vera-write-session": lease,
    }, body: JSON.stringify(body) }));
    expect(guarded.status).toBe(503);
    expect(await guarded.json()).toEqual({ error: "service_unavailable", liveHead: "unavailable" });
    expect(forwarded).toEqual([{ method: "PUT", path: `/v1/projects/${project.projectId}/document`,
      authorization: bearer("editor"), cookie: null }]);
    expect(forwardedBodies).toEqual([{ ...body, writeSessionId: lease }]);
    expect(await h.service.getDocument(project.projectId, h.owner)).toEqual(before);
  });
});
