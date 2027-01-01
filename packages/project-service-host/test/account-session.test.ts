import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import { MAX_PROJECT_API_BODY_BYTES } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";

it("still requires a write session for binding and other non-frame media POSTs (#2291)", async () => {
  const h = await accountFixture();
  try {
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    for (const action of ["bind", "describe"]) {
      const response = await h.request("/authoring/research-media", "owner", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, timelineProjectId: h.projectId, clipRowId: randomUUID(),
          expectedRevision: before.revision, expectedDigest: before.digest,
          expectedRowEditRevision: before.document.rowEditRevision ?? 0 }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "write_session_required" });
    }
  } finally { await h.stop(); }
}, 90_000);

it("lets any member watch a Library clip without a write session, and nobody else (#793)", async () => {
  const h = await accountFixture();
  try {
    const watch = (who: string) => h.request("/authoring/research-library-media", who, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "describe", timelineProjectId: h.projectId, researchProjectId: randomUUID(),
        clipId: randomUUID(), clipVersion: 1 }),
    });
    // This host has no Research, so a member gets past the gate and finds nothing there.
    for (const who of ["owner", "editor", "viewer"]) expect((await watch(who)).status, who).not.toBe(403);
    const outsider = await watch("outsider");
    expect(outsider.status).toBe(403);
    expect(await outsider.json()).toEqual({ error: "action_not_allowed" });
  } finally { await h.stop(); }
}, 90_000);

it("admits large account saves only with a verified session and CSRF, without bypassing edit authorization", async () => {
  const h = await accountFixture();
  try {
    const payload = "{}" + " ".repeat(MAX_PROJECT_API_BODY_BYTES);
    const route = `/authoring/projects/${h.projectId}/document`;
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    for (const [method, path] of [["POST", "/authoring/command"], ["PUT", route]] as const) {
      for (const headers of [{ cookie: "forged" }, { "x-vera-csrf": "forged" }, { origin: "https://evil.test" }]) {
        const denied = await h.request(path, "owner", {
          method, headers: { "content-type": "application/json", ...headers }, body: payload,
        });
        expect(denied.status).toBe(413);
        expect(await denied.json()).toEqual({ error: "request_too_large" });
      }
      const admitted = await h.request(path, "owner", {
        method, headers: { "content-type": "application/json" }, body: payload,
      });
      expect(admitted.status).toBe(403);
      expect(await admitted.json()).toEqual({ error: "write_session_required" });
    }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

it("isolates identities over real HTTP, rejects forgery/CSRF/cross-origin, and promptly revokes live sockets", async () => {
  const h = await accountFixture();
  const client = new CollaborationClient();
  let socket: Awaited<ReturnType<typeof connectCollaborationSocket>> | undefined;
  try {
    const route = `/authoring/projects/${h.projectId}`;
    for (const who of ["owner", "editor", "viewer"]) {
      const response = await h.request("/authoring/account", who);
      expect(await response.json()).toMatchObject({ actorId: h.actors[who]!.principalId });
      expect((await h.request(route + "/access", who)).status).toBe(200);
    }
    expect((await h.request(route, "outsider")).status).toBe(403);
    expect((await h.request(route, "owner", { headers: { cookie: "forged", authorization: h.bearers.owner!,
      "x-vera-session": h.qaToken } })).status).toBe(401);
    expect((await h.request(route, "owner", { headers: { "x-vera-csrf": "forged" } })).status).toBe(403);
    expect((await h.request(route, "owner", { headers: { origin: "https://evil.test" } })).status).toBe(403);
    expect((await h.request("/authoring/account", "owner", { headers: { origin: "https://evil.test" } })).status).toBe(403);
    expect((await h.request(route, "owner", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await h.request("/authoring/session", "owner", { method: "POST" })).status).toBe(404);
    expect((await fetch(h.origin + `/v1/projects/${h.projectId}`, { headers: { cookie: h.cookies.owner! } })).status).toBe(401);
    const lease = await h.request(route + "/write-session", "editor", { method: "POST",
      headers: { "content-type": "application/json" }, body: "{}" });
    const { writeSessionId } = await lease.json() as { writeSessionId: string };
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect((await h.request(route + "/document", "viewer", { method: "PUT",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: before.revision,
        clientMutationId: randomUUID(), document: before.document }) })).status).toBe(403);
    // Both role changes can happen between browser polls; the old lease must stay invalid.
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    expect((await h.request(route + "/document", "editor", { method: "PUT", headers: {
      "content-type": "application/json", "x-vera-write-session": writeSessionId },
      body: JSON.stringify({ expectedRevision: before.revision, clientMutationId: randomUUID(),
        document: before.document, writeSessionId }) })).status).toBe(403);

    // An account cookie cannot authenticate a raw WebSocket upgrade.
    await expect(connectCollaborationSocket(client, h.origin.replace("http:", "ws:") +
      `/v1/projects/${h.projectId}/collaboration`, { cookie: h.cookies.owner!, origin: "https://evil.test" }))
      .rejects.toThrow();
    socket = await connectCollaborationSocket(client, h.origin.replace("http:", "ws:") +
      `/v1/projects/${h.projectId}/collaboration`, { authorization: h.bearers.editor! });
    await expect.poll(() => client.canEdit).toBe(true);
    const member = route + `/members/${h.actors.editor!.principalId}`;
    expect((await h.request(member, "owner", { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "viewer" }) })).status).toBe(200);
    await expect.poll(() => client.roster.find((entry) => entry.actorId === h.actors.editor!.principalId)?.canEdit).toBe(false);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).revision).toBe(before.revision);
    expect((await h.request(member, "owner", { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: null }) })).status).toBe(200);
    expect(await socket.closed).toBe(4403);
    expect((await h.request(route, "editor")).status).toBe(403);
    expect((await h.request("/authoring/account/sign-out", "owner", { method: "POST" })).status).toBe(200);
    expect((await h.request(route, "owner")).status).toBe(401);
  } finally { socket?.close(); if (socket) await socket.closed; client.destroy(); await h.stop(); }
}, 90_000);

it("fails closed when account mode has no provider, without falling back to QA", async () => {
  const h = await accountFixture(true);
  try {
    expect((await h.request("/authoring/account")).status).toBe(503);
    expect((await h.request(`/authoring/projects/${h.projectId}`)).status).toBe(503);
    expect(h.host.authoringLaunchCode).toBeUndefined();
  } finally { await h.stop(); }
}, 90_000);


it("serves the Resolve inventory to members only and routes the agent's report to its own login", async () => {
  const h = await accountFixture();
  try {
    const path = `/authoring/projects/${h.projectId}/resolve-inventory`;
    const response = await h.request(path, "viewer");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ computers: [] });
    expect((await h.request(path, "outsider")).status).toBe(403);
    expect((await h.request(path, "owner", { method: "POST" })).status).toBe(403);
    // Being signed in as a person is not a way to report for a computer.
    const agent = `/v1/agent/projects/${h.projectId}/resolve-inventory`;
    const body = JSON.stringify({ schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(),
      checkedAt: "2026-12-01T16:00:00.000Z", outcome: "not_running", resolve: null, lists: null, items: null });
    expect((await h.request(agent, "owner", { method: "POST", body,
      headers: { "content-type": "application/json" } })).status).toBe(401);
  } finally { await h.stop(); }
}, 90_000);

it("checks current account membership on every passive build display read", async () => {
  const h = await accountFixture();
  try {
    const path = `/authoring/projects/${h.projectId}/builds/latest-display`;
    const response = await h.request(path, "viewer");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ build: null });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await h.request(path, "outsider")).status).toBe(403);
    expect((await h.request(`/authoring/projects/${randomUUID()}/builds/latest-display`, "owner")).status).toBe(403);
    expect((await h.request(path, "owner", { headers: { origin: "https://elsewhere.test" } })).status).toBe(403);
    expect((await h.request(path + "?other=1")).status).toBe(403);
    expect((await h.request(path, "owner", { method: "POST" })).status).toBe(403);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.viewer!.principalId, null);
    expect((await h.request(path, "viewer")).status).toBe(403);
  } finally { await h.stop(); }
}, 90_000);
