import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { initialProject } from "../../project-documents/test/helpers.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { accountFixture } from "./account-fixture.js";

it("serves the shared dictionary over authenticated HTTP, independently of the script lease and revision", async () => {
  const h = await accountFixture();
  try {
    const base = `/authoring/projects/${h.projectId}`;
    const path = base + "/dictionary";
    const other = initialProject();
    await h.documents.createProject(h.actors.owner!, other);
    await h.addResearcher();
    const before = await Promise.all([
      h.documents.getDocument(h.projectId, h.actors.owner!),
      h.documents.getSettings(h.projectId, h.actors.owner!),
    ]);
    const add = (who: string, word: string, headers: Record<string, string> = {}) =>
      h.request(path + "/words", who, { method: "POST",
        headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ word }) });
    const remove = (who: string, word: string) =>
      h.request(path + "/words/" + encodeURIComponent(word), who, { method: "DELETE" });
    const list = async (who: string, target = path) => {
      const response = await h.request(target, who);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return await response.json();
    };
    const expected = (words: string[], projectId = h.projectId) =>
      ({ schemaVersion: "authoring-project-dictionary/v1", projectId, words });
    expect(await list("viewer")).toEqual(expected([]));
    expect((await h.request(path, "outsider")).status).toBe(403);
    expect((await add("editor", "José", { "x-vera-csrf": "wrong" })).status).toBe(403);
    expect((await add("editor", "José", { origin: "https://other.test" })).status).toBe(403);
    expect((await add("editor", "José", { cookie: "invalid" })).status).toBe(401);
    expect((await add("viewer", "José")).status).toBe(403);
    expect((await add("researcher", "José")).status).toBe(403);
    expect((await add("outsider", "José")).status).toBe(403);

    // No write session has been opened by any actor.
    const added = await add("editor", "José");
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ projectId: h.projectId, word: "José", changed: true });
    const repeat = await add("editor", "JOSE\u0301");
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ projectId: h.projectId, word: "José", changed: false });
    expect(await list("owner")).toEqual(expected(["José"]));
    expect(await list("viewer")).toEqual(expected(["José"]));
    expect(await list("owner", `/authoring/projects/${other.projectId}/dictionary`)).toEqual(expected([], other.projectId));
    expect((await remove("editor", "José")).status).toBe(403);
    expect((await remove("viewer", "José")).status).toBe(403);
    const ordinary = await h.request(base + "/document", "editor", { method: "PUT",
      headers: { "content-type": "application/json" }, body: "{}" });
    expect(ordinary.status).toBe(403);
    expect(await ordinary.json()).toEqual({ error: "write_session_required" });

    await h.restart();
    expect(await list("viewer")).toEqual(expected(["José"]));
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.outsider!.principalId, "producer");
    const removed = await remove("outsider", "JOSÉ");
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ projectId: h.projectId, word: "José", changed: true });
    expect((await add("editor", "Matthew")).status).toBe(200);
    const ownerRemoved = await remove("owner", "MATTHEW");
    expect(ownerRemoved.status).toBe(200);
    expect(await ownerRemoved.json()).toEqual({ projectId: h.projectId, word: "Matthew", changed: true });
    const missing = await remove("owner", "Matthew");
    expect(missing.status).toBe(200);
    expect(await missing.json()).toEqual({ projectId: h.projectId, word: "Matthew", changed: false });
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    expect((await add("editor", "Denied")).status).toBe(403);
    expect(await list("editor")).toEqual(expected([]));
    expect(await Promise.all([
      h.documents.getDocument(h.projectId, h.actors.owner!),
      h.documents.getSettings(h.projectId, h.actors.owner!),
    ])).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

it("applies every role's dictionary permission in local mode, where the page has no account of its own", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const producer = "outsider";
    const origin = "http://127.0.0.1:38429";
    // The local page never sends an identity: the host adds the one it was started with.
    const local = async (who: string) => {
      const host = createAuthoringHandler(origin, h.bearers[who]!, async (request) => await fetch(
        request.url.replace(origin, h.origin), { method: request.method, headers: request.headers,
          ...(request.body === null ? {} : { body: await request.text() }) }));
      const headers = { Origin: origin, "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1", "Content-Type": "application/json" };
      const enrolled = await host.handle(new Request(origin + "/authoring/session",
        { method: "POST", headers: { ...headers, "X-VERA-Launch": host.launchCode }, body: "{}" }));
      const { sessionProof } = await enrolled!.json() as { sessionProof: string };
      return async (method: string, path = "", body?: unknown) => {
        const response = (await host.handle(new Request(`${origin}/authoring/projects/${h.projectId}/dictionary${path}`, {
          method, headers: { ...headers, "X-VERA-Session": sessionProof },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) })))!;
        return { status: response.status, body: await response.json() as unknown };
      };
    };
    const outside = await local(producer);
    expect((await outside("GET")).status).toBe(403);
    expect((await outside("POST", "/words", { word: "Ada" })).status).toBe(403);
    expect((await outside("DELETE", "/words/Ada")).status).toBe(403);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors[producer]!.principalId, "producer");
    for (const [who, adds, removes] of [["owner", true, true], [producer, true, true], ["editor", true, false],
      ["researcher", false, false], ["viewer", false, false]] as const) {
      const call = await local(who);
      expect((await call("GET")).body, who).toMatchObject({ words: [] });
      expect((await call("POST", "/words", { word: "José" })).status, who + " add").toBe(adds ? 200 : 403);
      expect((await call("GET")).body, who).toMatchObject({ words: adds ? ["José"] : [] });
      expect((await call("DELETE", "/words/" + encodeURIComponent("JOSÉ"))).status, who + " remove").toBe(removes ? 200 : 403);
      expect((await call("GET")).body, who).toMatchObject({ words: adds && !removes ? ["José"] : [] });
      await h.documents.removeDictionaryWord(h.projectId, h.actors.owner!, "José");
    }
  } finally { await h.stop(); }
}, 90_000);
