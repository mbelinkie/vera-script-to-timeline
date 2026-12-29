import { randomBytes, randomUUID } from "node:crypto";
import { ProjectAuthorizationService } from "@vera/project-authorization";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { hasPostgres } from "./disposable-postgres.js";
import { sharedNextHost } from "./shared-next-host.js";
import { createSharedCatalogPgPool } from "../src/pg-pool.js";
import { createResolveCheckHandler } from "../src/resolve-check-handler.js";
import { createProjectApiWiring } from "../src/serve.js";
import type { ResolveCheckPort } from "../src/resolve-check.js";

function fixturePort() {
  const permits = vi.fn<ResolveCheckPort["permits"]>(() => false);
  const check = vi.fn<ResolveCheckPort["check"]>(projectId => Promise.resolve({
    projectId, computer: "synthetic-edit-bay", checkedAt: new Date().toISOString(),
    outcome: "checked", edition: "studio", version: "21.2.0.6",
  }));
  return { permits, check };
}

it("checks exactly once for the current bound Producer without saving pending live edits, settings, inventory or builds", async () => {
  const port = fixturePort();
  const h = await accountFixture(false, 60_000, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, { resolveCheck: port });
  const client = new CollaborationClient();
  let socket: Awaited<ReturnType<typeof connectCollaborationSocket>> | undefined;
  try {
    const path = `/authoring/projects/${h.projectId}/resolve-check`;
    const post = (who = "owner", options: RequestInit = {}, target = path) =>
      h.request(target, who, { method: "POST", ...options });
    const raw = (target = path.replace("/authoring", "/v1"), options: RequestInit = {}) =>
      fetch(h.origin + target, { method: "POST", ...options });
    port.permits.mockImplementation((id, principal) => id === h.projectId &&
      principal.principalId === h.actors.owner!.principalId);
    await h.addResearcher();
    for (const who of ["editor", "viewer", "researcher", "outsider"]) expect((await post(who)).status, who).toBe(403);
    expect((await post("owner", { headers: { cookie: "" } })).status).toBe(401);
    expect((await post("owner", { headers: { "x-vera-csrf": "wrong" } })).status).toBe(403);
    expect((await post("owner", { headers: { origin: "https://other.test", "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await post("owner", { headers: { "x-vera-authoring": "0" } })).status).toBe(403);
    expect((await post("owner", { body: "{}" })).status).toBe(400);
    expect((await post("owner", {}, path + "?computer=other")).status).toBe(403);
    expect((await post("owner", {}, path.replace(h.projectId, randomUUID()))).status).toBe(403);
    expect((await raw()).status).toBe(401);
    expect((await raw(undefined, { headers: { authorization: h.bearers.viewer! } })).status).toBe(403);
    expect((await raw(undefined, { method: "GET", headers: { authorization: h.bearers.owner! } })).status).toBe(404);
    expect((await raw(undefined, { body: '{"computer":"other"}', headers: { authorization: h.bearers.owner! } })).status).toBe(400);
    expect(port.check).not.toHaveBeenCalled();

    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    expect((await post("editor")).status).toBe(503); // Producer, but not this computer's builder.
    expect(port.check).not.toHaveBeenCalled();
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    socket = await connectCollaborationSocket(client, h.origin.replace(/^http:/u, "ws:") +
      `/v1/projects/${h.projectId}/collaboration`, { authorization: h.bearers.editor! });
    await expect.poll(() => [client.state, client.status?.materialization]).toEqual(["synced", "current"]);
    const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
    client.change(root => {
      const row = (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("Expected a narration row");
      row.text = "goodbye";
    });
    await client.whenSynced();
    expect(client.status?.materialization).toBe("pending");
    const tables = ["stt_project_settings", "stt_settings_revisions", "stt_document_heads",
      "stt_document_revisions", "stt_build_submissions", "stt_build_requests", "stt_build_dispatches",
      "stt_resolve_checks", "stt_resolve_computers", "stt_resolve_items"];
    const snapshot = async () => Promise.all(tables.map(async table =>
      (await h.db.query(`SELECT * FROM ${table}`)).rows));
    const before = await snapshot();
    const response = await post();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ projectId: h.projectId, computer: "synthetic-edit-bay",
      checkedAt: expect.any(String) as unknown, outcome: "checked", edition: "studio", version: "21.2.0.6" });
    expect(port.check).toHaveBeenCalledTimes(1);
    expect(port.check.mock.calls[0]?.slice(0, 2)).toEqual([h.projectId, h.actors.owner]);
    expect(await snapshot()).toEqual(before);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).revision).toBe(head.revision);
    expect(client.status?.materialization).toBe("pending");

    port.check.mockImplementationOnce(projectId => Promise.resolve({ projectId, computer: "synthetic-edit-bay",
      checkedAt: new Date().toISOString(), outcome: "not_running" }));
    expect(await (await post()).json()).toMatchObject({ outcome: "not_running", computer: "synthetic-edit-bay" });
    port.check.mockImplementationOnce(projectId => Promise.resolve({ projectId, computer: "synthetic-edit-bay",
      checkedAt: "2000-01-01T00:00:00.000Z", outcome: "not_running" }));
    expect((await post()).status).toBe(503);
    port.check.mockImplementationOnce(() => Promise.resolve({ projectId: randomUUID(), computer: "other",
      checkedAt: new Date().toISOString(), outcome: "not_running" }));
    expect((await post()).status).toBe(503);
    port.check.mockRejectedValueOnce(new Error("private native detail"));
    const failed = await post();
    expect([failed.status, await failed.json()]).toEqual([503, { error: "resolve_check_unavailable" }]);
    expect(await snapshot()).toEqual(before);

    // Real membership changes between native invocation and receipt delivery.
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    port.permits.mockImplementation((id, p) => id === h.projectId && p.principalId === h.actors.editor!.principalId);
    port.check.mockImplementationOnce(async projectId => {
      await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
      return { projectId, computer: "synthetic-edit-bay", checkedAt: new Date().toISOString(), outcome: "not_running" };
    });
    expect((await post("editor")).status).toBe(403);
    const calls = port.check.mock.calls.length;
    expect((await post("editor")).status).toBe(403);
    expect(port.check).toHaveBeenCalledTimes(calls);
  } finally { socket?.close(); if (socket) await socket.closed; client.destroy(); await h.stop(); }
}, 90_000);

it("requires the local browser launch proof, current role and trusted binding", async () => {
  const port = fixturePort();
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    true, undefined, undefined, { resolveCheck: port });
  try {
    const path = "/authoring/projects/" + h.projectId + "/resolve-check";
    const headers = { origin: h.origin, "sec-fetch-site": "same-origin", "x-vera-authoring": "1" };
    const post = (extra: Record<string, string> = {}) => fetch(h.origin + path, { method: "POST", headers: { ...headers, ...extra } });
    port.permits.mockImplementation((id, principal) => id === h.projectId && principal.principalId === h.actors.editor!.principalId);
    expect((await post()).status).toBe(401);
    const enrolled = await fetch(h.origin + "/authoring/session", { method: "POST",
      headers: { ...headers, "x-vera-launch": h.host.authoringLaunchCode! } });
    expect(enrolled.status).toBe(200);
    const { sessionProof } = await enrolled.json() as { sessionProof: string };
    const proof = { "x-vera-session": sessionProof };
    expect((await post(proof)).status).toBe(403);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    expect((await post({ ...proof, origin: "https://other.test" })).status).toBe(403);
    expect((await post({ "x-vera-session": "wrong" })).status).toBe(401);
    expect(port.check).not.toHaveBeenCalled();
    expect((await post(proof)).status).toBe(200);
    expect(port.check).toHaveBeenCalledTimes(1);
  } finally { await h.stop(); }
}, 90_000);

it("refuses a missing checker without inventing a fresh result", async () => {
  const h = await accountFixture();
  try {
    const path = "/authoring/projects/" + h.projectId + "/resolve-check";
    const response = await h.request(path, "owner", { method: "POST" });
    expect([response.status, await response.json()]).toEqual([503, { error: "resolve_check_unavailable" }]);
  } finally { await h.stop(); }
}, 90_000);

it.skipIf(!hasPostgres)("checks current archived catalog authority before invoking even a bound port", async () => {
  const h = await sharedNextHost(randomBytes(32).toString("base64url"));
  const pool = createSharedCatalogPgPool(h.config);
  const port = fixturePort();
  try {
    port.permits.mockReturnValue(true);
    const auth = new ProjectAuthorizationService(pool, undefined, "shared-catalog");
    const route = createResolveCheckHandler(auth, { authenticate: () =>
      Promise.resolve({ issuer: "vera-catalog", subject: h.ids.owner }) }, port);
    const request = () => new Request("http://127.0.0.1/v1/projects/" + h.projectId + "/resolve-check", { method: "POST" });
    expect((await route(request())).status).toBe(200);
    await h.admin.query("UPDATE public.projects SET state='archived' WHERE id=$1", [h.projectId]);
    const denied = await route(request());
    expect([denied.status, await denied.json()]).toEqual([409, { error: "project_archived" }]);
    expect(port.check).toHaveBeenCalledTimes(1);
  } finally { await pool.close(); await h.stop(); }
}, 120_000);

it("bypasses both collaboration flush paths only for the diagnostic", async () => {
  const route = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json({ ok: true })));
  const flush = vi.fn(() => Promise.resolve(null)), revalidate = vi.fn(() => Promise.resolve());
  const hasPending = vi.fn(() => true), isActive = vi.fn(() => true);
  const { handleApi } = createProjectApiWiring(route, { hasPending, isActive, flush }, { revalidate });
  const root = "http://127.0.0.1/v1/projects/" + randomUUID();
  await handleApi(new Request(root + "/resolve-check", { method: "POST" }));
  expect(route).toHaveBeenCalledTimes(1);
  expect(hasPending).not.toHaveBeenCalled();
  expect(isActive).not.toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
  await handleApi(new Request(root + "/document", { method: "PUT", body: "{}" }));
  expect(flush).toHaveBeenCalledTimes(2);
  expect(revalidate).toHaveBeenCalledTimes(1);
});
