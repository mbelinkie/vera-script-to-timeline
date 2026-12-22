import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { researchCandidate, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { loadResearchReaders, ResearchReadersRefusal } from "../src/research-readers.js";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 90_000 });
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const issuer = "https://account.synthetic.test";
const latest = { ...researchCandidate(), version: 4, englishText: "Private revised Research words" };

/** A loopback Research stand-in that authorizes only by the bearer it receives. */
async function research(statusFor: (authorization: string) => number) {
  const seen: Array<{ method: string; url: string; authorization: string }> = [];
  const server: Server = createServer((request, response) => {
    const authorization = request.headers.authorization ?? "";
    seen.push({ method: request.method!, url: request.url!, authorization });
    const status = statusFor(authorization);
    response.writeHead(status, { "content-type": "application/json", ...(status === 302 ? { location: "/elsewhere" } : {}) });
    response.end(JSON.stringify(status === 200 ? latest : { error: { message: "Private Research refusal" } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => server.close(resolve)));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function hostWith(url: string) {
  const host = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, false, { url, readers: [
      { issuer, subject: "editor", bearer: "editor-research-credential" },
      { issuer, subject: "viewer", bearer: "viewer-research-credential" },
    ] });
  cleanups.push(host.stop);
  const occurrence = researchOccurrence(688100, true);
  const document = structuredClone(host.document);
  document.activeDraft.blocks.push(occurrence);
  await host.documents.putDocument(host.projectId, host.actors.owner!, {
    expectedRevision: 0, clientMutationId: randomUUID(), document,
  });
  const base = `${host.origin}/v1/projects/${host.projectId}/research-choices`;
  const read = (who: string) => fetch(`${base}/compare?occurrenceId=${occurrence.id}`,
    { headers: { authorization: host.bearers[who]! } });
  const update = (who: string) => fetch(`${base}/choice`, { method: "POST",
    headers: { authorization: host.bearers[who]!, "content-type": "application/json" },
    body: JSON.stringify({ choice: "update", occurrenceId: occurrence.id, researchProjectId: latest.projectId,
      clipId: latest.id, expectedRevision: 1, expectedClipVersion: 3, expectedLatestVersion: 4,
      clientMutationId: randomUUID() }) });
  const revision = async () => (await host.documents.getDocument(host.projectId, host.actors.owner!)).revision;
  return { read, update, revision };
}

describe("per-person Research reads", () => {
  it("asks Research again on every read, with only the asking person's credential", async () => {
    let editorStatus = 200;
    const service = await research(authorization =>
      authorization === "Bearer editor-research-credential" ? editorStatus : 403);
    const host = await hostWith(service.url);

    const compared = await host.read("editor");
    expect(compared.status).toBe(200);
    expect(await compared.json()).toMatchObject({ assessment: { kind: "update_available",
      pinned: { clipVersion: 3 }, latest: { clipVersion: 4, englishText: latest.englishText } } });
    expect(service.seen).toEqual([{ method: "GET", authorization: "Bearer editor-research-credential",
      url: `/api/projects/${latest.projectId}/clips/${latest.id}` }]);

    // A Timeline Viewer whose own Research access is refused learns nothing.
    const viewer = await host.read("viewer");
    expect(viewer.status).toBe(403);
    expect(await viewer.json()).toEqual({ error: "action_not_allowed" });
    expect(service.seen.at(-1)?.authorization).toBe("Bearer viewer-research-credential");

    // The Timeline owner has no Research credential here and may not borrow one;
    // the outsider is refused by Timeline first. Neither reaches Research.
    const before = service.seen.length;
    for (const who of ["owner", "outsider"]) {
      const refused = await host.read(who);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: "action_not_allowed" });
    }
    expect(service.seen).toHaveLength(before);

    // Access withdrawn (or a credential expired) after Compare: no cached grant.
    for (const status of [403, 401]) {
      editorStatus = status;
      const revoked = await host.update("editor");
      expect(revoked.status).toBe(403);
      expect(await revoked.json()).toEqual({ error: "action_not_allowed" });
    }
    // An outage or a redirect is unavailable, never treated as permission.
    for (const status of [500, 302, 404]) {
      editorStatus = status;
      const failed = await host.update("editor");
      expect(failed.status).toBe(503);
      expect(await failed.json()).toEqual({ error: "service_unavailable" });
    }
    expect(await host.revision()).toBe(1);
    editorStatus = 200;
    expect((await host.update("editor")).status).toBe(200);
    expect(await host.revision()).toBe(2);
  });

  it("loads only a private, exact file that never shares one credential between people", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-research-readers-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, "readers.json");
    const editor = { issuer, subject: "editor", bearer: "one" };
    const save = async (value: unknown, mode = 0o600) => {
      await writeFile(path, JSON.stringify(value));
      await chmod(path, mode);
      return loadResearchReaders(path);
    };
    expect(await save({ version: 1, readers: [editor] })).toEqual([editor]);
    for (const readers of [[], [editor, { ...editor, subject: "viewer" }], [editor, { ...editor, bearer: "two" }],
      [{ ...editor, bearer: "a\r\nb" }], [{ ...editor, bearer: "" }], [{ ...editor, role: "owner" }], [null]]) {
      await expect(save({ version: 1, readers })).rejects.toBeInstanceOf(ResearchReadersRefusal);
    }
    await expect(save({ version: 2, readers: [editor] })).rejects.toBeInstanceOf(ResearchReadersRefusal);
    await expect(save(null)).rejects.toBeInstanceOf(ResearchReadersRefusal);
    await expect(save({ version: 1, readers: [editor] }, 0o644)).rejects.toBeInstanceOf(ResearchReadersRefusal);
    await save({ version: 1, readers: [editor] });
    await expect(loadResearchReaders(path, root)).rejects.toBeInstanceOf(ResearchReadersRefusal);
  });
});
