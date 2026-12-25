import { randomUUID } from "node:crypto";
import type { SuiteIdentityPort } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProjectApiHandler } from "../src/api.js";
import { ProjectDocumentService } from "../src/service.js";
import { harness, initialProject } from "./helpers.js";

vi.setConfig({ testTimeout: 90_000 });
const cleaners: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleaners.splice(0)) await cleanup(); });

// Synthetic identity adapter, never a production header-based authenticator.
const identity: SuiteIdentityPort = {
  // eslint-disable-next-line @typescript-eslint/require-await
  authenticate: async (request) => {
    const subject = request.headers.get("X-Test-Identity");
    if (!subject) throw new Error("unverified");
    return { issuer: "https://trusted.suite.test", subject };
  },
};

async function setup() {
  const h = await harness();
  cleaners.push(async () => { await h.db.close(); });
  const projectId = initialProject().projectId;
  await h.service.createProject(h.owner, initialProject(projectId));
  await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "editor");
  await h.auth.changeMembership(projectId, h.owner, h.viewer.principalId, "viewer");
  const producer = await h.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "producer" });
  const researcher = await h.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "researcher" });
  await h.auth.changeMembership(projectId, h.owner, producer.principalId, "producer");
  await h.auth.changeMembership(projectId, h.owner, researcher.principalId, "researcher");
  const api = createProjectApiHandler({ identity, authorization: h.auth, documents: h.service });
  async function call(method: string, path = "", subject = "owner", json?: unknown, id = projectId) {
    const response = await api(new Request("https://local.stt.test/v1/projects/" + id + "/dictionary" + path, {
      method,
      headers: { ...(subject ? { "X-Test-Identity": subject } : {}),
        ...(json === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    }));
    expect(response.headers.get("cache-control")).toBe("no-store");
    return { status: response.status, body: await response.json() as unknown };
  }
  return { ...h, projectId, call };
}

describe("project dictionary API", () => {
  it("authorizes reads, writes and even no-ops against current project membership", async () => {
    const { call, projectId, auth, owner, editor } = await setup();
    const empty = { schemaVersion: "authoring-project-dictionary/v1", projectId, words: [] };
    for (const role of ["owner", "producer", "editor", "viewer", "researcher"]) {
      expect(await call("GET", "", role)).toEqual({ status: 200, body: empty });
    }
    expect((await call("GET", "", "")).status).toBe(401);
    expect((await call("GET", "", "outsider")).status).toBe(403);
    expect(await call("POST", "/words", "editor", { word: "Ada" }))
      .toEqual({ status: 200, body: { projectId, word: "Ada", changed: true } });
    for (const role of ["viewer", "researcher", "outsider"]) {
      expect((await call("POST", "/words", role, { word: "Ada" })).status).toBe(403);
      expect((await call("POST", "/words", role, { word: "Grace" })).status).toBe(403);
    }
    for (const role of ["editor", "viewer", "researcher", "outsider"]) {
      expect((await call("DELETE", "/words/Ada", role)).status).toBe(403);
      expect((await call("DELETE", "/words/Absent", role)).status).toBe(403);
    }
    expect(await call("DELETE", "/words/ADA", "producer"))
      .toEqual({ status: 200, body: { projectId, word: "Ada", changed: true } });
    expect(await call("DELETE", "/words/ADA", "owner"))
      .toEqual({ status: 200, body: { projectId, word: "ADA", changed: false } });
    await auth.changeMembership(projectId, owner, editor.principalId, "viewer");
    expect((await call("POST", "/words", "editor", { word: "Ada" })).status).toBe(403);
    await auth.changeMembership(projectId, owner, editor.principalId, null);
    expect((await call("GET", "", "editor")).status).toBe(403);
  });

  it("preserves original spelling, canonical equivalence, project scoping and all revisions", async () => {
    const { call, projectId, service, owner, pool, auth } = await setup();
    const other = initialProject();
    await service.createProject(owner, other);
    const before = await Promise.all([service.getProject(projectId, owner), service.getDocument(projectId, owner),
      service.getSettings(projectId, owner)]);
    const expanding = "\u0958".repeat(64);
    for (const word of ["José", "हिन्दी", "முருகன்", "ไทยที่", "ﬅ", "Σ", "ẞ", expanding]) {
      expect(await call("POST", "/words", "editor", { word }))
        .toEqual({ status: 200, body: { projectId, word, changed: true } });
    }
    for (const [word, original] of [["JOSE\u0301", "José"], ["ﬆ", "ﬅ"], ["ς", "Σ"], ["ß", "ẞ"], [expanding, expanding]]) {
      expect(await call("POST", "/words", "owner", { word }))
        .toEqual({ status: 200, body: { projectId, word: original, changed: false } });
    }
    const reloaded = new ProjectDocumentService(pool, auth);
    expect((await reloaded.getDictionary(projectId, owner)).words).toHaveLength(8);
    expect(await reloaded.getDictionary(other.projectId, owner))
      .toEqual({ schemaVersion: "authoring-project-dictionary/v1", projectId: other.projectId, words: [] });
    expect(await call("POST", "/words", "owner", { word: "José" }, other.projectId))
      .toMatchObject({ status: 200, body: { changed: true } });
    for (const word of ["JOSE\u0301", "ﬆ", expanding]) {
      expect(await call("DELETE", "/words/" + encodeURIComponent(word)))
        .toMatchObject({ status: 200, body: { changed: true } });
      expect(await call("DELETE", "/words/" + encodeURIComponent(word)))
        .toEqual({ status: 200, body: { projectId, word, changed: false } });
    }
    expect((await reloaded.getDictionary(projectId, owner)).words).toHaveLength(5);
    expect((await reloaded.getDictionary(other.projectId, owner)).words).toEqual(["José"]);
    expect(await Promise.all([service.getProject(projectId, owner), service.getDocument(projectId, owner),
      service.getSettings(projectId, owner)])).toEqual(before);
  });

  it("rejects invalid input, malformed path encoding and unapproved methods or fields", async () => {
    const { call } = await setup();
    for (const word of ["", "two words", "123", "-", "\u0301", "a\n", "a".repeat(65), "a/b", null, 42]) {
      expect(await call("POST", "/words", "owner", { word }))
        .toEqual({ status: 400, body: { error: "invalid_request" } });
    }
    for (const path of ["/words/%", "/words/%C0%AF", "/words/a%2Fb", "/words/%2520"]) {
      expect((await call("DELETE", path)).status).toBe(400);
    }
    expect((await call("POST", "/words", "owner", {})).status).toBe(400);
    expect((await call("POST", "/words", "owner", { word: "Ada", projectId: randomUUID() })).status).toBe(400);
    expect((await call("DELETE", "/words/Ada", "owner", {})).status).toBe(400);
    expect((await call("GET", "?unexpected=yes")).status).toBe(400);
    expect((await call("PUT", "/words", "owner", { word: "Ada" })).status).toBe(404);
    expect((await call("GET", "/words")).status).toBe(404);
    expect((await call("DELETE", "/words")).status).toBe(404);
    expect((await call("GET")).body).toMatchObject({ words: [] });
  });

  it("enforces the project cap without refusing duplicates or affecting other projects", async () => {
    const { db, call, projectId, service, owner } = await setup();
    // Seed a synthetic, valid set in one statement, then exercise the real API boundary.
    await db.query("INSERT INTO stt_project_dictionary_words(project_id,word_key,word) " +
      "SELECT $1, 'seed' || chr(97+i/676) || chr(97+(i/26)%26) || chr(97+i%26), " +
      "'seed' || chr(97+i/676) || chr(97+(i/26)%26) || chr(97+i%26) FROM generate_series(0,4998) i", [projectId]);
    expect(await call("POST", "/words", "editor", { word: "Last" }))
      .toMatchObject({ status: 200, body: { changed: true } });
    expect(await call("POST", "/words", "editor", { word: "LAST" }))
      .toEqual({ status: 200, body: { projectId, word: "Last", changed: false } });
    expect(await call("POST", "/words", "editor", { word: "Overflow" }))
      .toEqual({ status: 409, body: { error: "dictionary_limit_reached", limit: 5000 } });
    expect((await service.getDictionary(projectId, owner)).words).toHaveLength(5000);
    const other = initialProject();
    await service.createProject(owner, other);
    expect(await call("POST", "/words", "owner", { word: "Overflow" }, other.projectId))
      .toMatchObject({ status: 200, body: { changed: true } });
    expect((await call("DELETE", "/words/last")).status).toBe(200);
    expect(await call("POST", "/words", "editor", { word: "Overflow" }))
      .toMatchObject({ status: 200, body: { changed: true } });
    expect((await service.getDictionary(projectId, owner)).words).toHaveLength(5000);
  });
});
