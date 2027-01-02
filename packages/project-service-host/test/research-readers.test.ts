import { createHmac, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ResearchChoiceReadService } from "@vera/project-documents";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { researchCandidate, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { loadResearchReaders, ResearchReadersRefusal } from "../src/research-readers.js";
import { resolveResearchClipAudioSource } from "../src/research-media-authoring.js";
import { sharedResearchSettings } from "../src/serve-shared.js";
import { createSharedResearchAccess, RESEARCH_CREDENTIAL_PATH } from "../src/shared-research.js";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 90_000 });
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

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

describe("shared Research loopback", () => {
  it("defaults off and selects settings by Timeline project", () => {
    expect(sharedResearchSettings({ VERA_RESEARCH_URL: "http://127.0.0.1:43111" }, "/release")).toEqual({});
    const env = { VERA_STT_SHARED_RESEARCH_ORIGIN: "http://127.0.0.1:40180",
      VERA_STT_SHARED_RESEARCH_MEDIA_ROOT: "/media", VERA_STT_SHARED_RESEARCH_PYTHON: "/python",
      VERA_STT_SHARED_RESEARCH_PREPARED_ROOT: "/prepared", VERA_STT_SHARED_RESEARCH_PREVIEW_CACHE_ROOT: "/preview-cache" };
    expect(() => sharedResearchSettings({ ...env, VERA_STT_SHARED_RESEARCH_ORIGIN: "http://127.0.0.1:40180/public" }, "/release"))
      .toThrow();
    const { accountResearchMedia, accountScriptPreview } = sharedResearchSettings(env, "/release");
    expect(accountScriptPreview).toMatchObject({ projectId: null, mediaRoot: "/media", cacheRoot: "/preview-cache", python: "/python" });
    expect(accountResearchMedia!("one")).toMatchObject({ projectId: "one", preparedInputs: "/prepared/one" });
    expect(accountResearchMedia!("two")).toMatchObject({ projectId: "two", preparedInputs: "/prepared/two" });
    expect(accountResearchMedia!("one")).toBe(accountResearchMedia!("one"));
  });

  it("shares a generation-bound catalog and uses the person's credential even in the cut worker", async () => {
    vi.stubEnv("VERA_RESEARCH_BEARER", "ambient-host-bearer");
    const host = await accountFixture();
    cleanups.push(host.stop);
    const editor = host.actors.editor!, other = host.actors.viewer!, outsider = host.actors.owner!;
    const occurrence = researchOccurrence(688200, true);
    const document = structuredClone(host.document);
    document.activeDraft.blocks.push(occurrence);
    await host.documents.putDocument(host.projectId, outsider, {
      expectedRevision: 0, clientMutationId: randomUUID(), document,
    });
    const db = new PGlite();
    cleanups.push(() => db.close());
    await db.exec("CREATE TABLE users (id uuid PRIMARY KEY, admission_disabled boolean DEFAULT false, admission_generation bigint DEFAULT 0); " +
      "CREATE TABLE project_members (user_id uuid REFERENCES users(id));");
    await db.query("INSERT INTO users(id) VALUES ($1), ($2), ($3)", [editor.principalId, other.principalId, outsider.principalId]);
    await db.query("INSERT INTO project_members VALUES ($1), ($2)", [editor.principalId, other.principalId]);
    const generation = new Map<string, string>([[editor.principalId, "0"], [other.principalId, "0"]]);
    const issued = new Map<string, { personId: string; admissionGeneration: string }>();
    const usedProofs = new Set<string>();
    const seen: Array<{ target: string; bearer: string }> = [];
    const secret = "synthetic-front-door-secret";
    let credentialStatus = 204, readStatus = 200;
    const server = createServer((req, res) => {
      const target = req.url!;
      const bearer = req.headers.authorization?.replace(/^Bearer /u, "") ?? "";
      seen.push({ target, bearer });
      if (target === RESEARCH_CREDENTIAL_PATH && req.method === "POST") {
        let body = "";
        req.setEncoding("utf8").on("data", (part: string) => { body += part; }).on("end", () => {
          const claims = JSON.parse(body) as { personId: string; admissionGeneration: string; issuedAt: number };
          const proof = createHmac("sha256", secret).update("vera-authoring-research/v1\n").update(body).digest("base64url");
          const age = Date.now() - claims.issuedAt;
          if (bearer || proof !== req.headers["x-vera-authoring-proof"] ||
              age < 0 || age > 5_000 || generation.get(claims.personId) !== claims.admissionGeneration ||
              usedProofs.has(proof)) {
            res.writeHead(403).end();
            return;
          }
          usedProofs.add(proof);
          if (credentialStatus !== 204) { res.writeHead(credentialStatus).end(); return; }
          const token = randomUUID();
          issued.set(token, claims);
          res.writeHead(204, { "X-Vera-Research-Credential": token }).end();
        });
        return;
      }
      const claims = issued.get(bearer);
      if (!claims || generation.get(claims.personId) !== claims.admissionGeneration) {
        res.writeHead(403).end();
        return;
      }
      if (readStatus !== 200) { res.writeHead(readStatus).end(); return; }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(target === "/api/projects"
        ? [{ id: latest.projectId, name: "Synthetic Research" }] : latest));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const access = createSharedResearchAccess({ connect: () => Promise.resolve(db) }, url, secret);
    expect(await access.accountResearchCatalog(outsider)).toBeUndefined();
    await expect(access.researchFor(outsider)).rejects.toMatchObject({ status: 403 });
    const choices = new ResearchChoiceReadService(host.documents, access.researchChoiceReadPort);
    const compare = (who: typeof editor) => choices.compare(host.projectId, who, occurrence.id);
    const refusal = { status: 403, code: "action_not_allowed" };
    await expect(compare(outsider)).rejects.toMatchObject(refusal);
    expect(seen).toEqual([]);
    credentialStatus = 401;
    await expect(compare(editor)).rejects.toMatchObject(refusal);
    expect(seen.map(({ target }) => target)).toEqual([RESEARCH_CREDENTIAL_PATH]);
    credentialStatus = 204;
    readStatus = 403;
    await expect(compare(editor)).rejects.toMatchObject(refusal);
    expect(seen.at(-1)?.target).toBe(`/api/projects/${latest.projectId}/clips/${latest.id}`);
    readStatus = 500;
    await expect(compare(editor)).rejects.toMatchObject({ status: 503, code: "service_unavailable" });
    readStatus = 200;
    seen.length = 0;

    const catalog = await access.researchFor(editor);
    expect(await access.accountResearchCatalog(editor)).toBe(catalog);
    expect(await access.researchFor(other)).not.toBe(catalog);
    await catalog.projects();
    await expect(access.researchChoiceReadPort.readCurrentClip(editor, latest.projectId, latest.id)).resolves.toMatchObject({ id: latest.id });
    await (await access.researchFor(other)).projects();
    const reads = seen.filter(({ bearer }) => bearer);
    expect(reads.map(({ bearer }) => issued.get(bearer)?.personId)).toEqual([editor.principalId, editor.principalId, other.principalId]);
    expect(new Set(reads.map(({ bearer }) => bearer)).size).toBe(3);
    expect(await access.accountResearchCatalog(editor)).toBe(catalog);

    const secondAccess = createSharedResearchAccess({ connect: () => Promise.resolve(db) }, url, secret);
    const secondCatalog = await secondAccess.researchFor(editor);
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, index) =>
      (index % 2 ? secondCatalog : catalog).projects()));
    expect(results).toEqual(Array.from({ length: 50 }, () => ({
      status: "fulfilled", value: [{ id: latest.projectId, name: "Synthetic Research" }],
    })));

    const dir = await mkdtemp(join(tmpdir(), "vera-shared-research-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const worker = join(dir, "worker");
    // Verify the actual spawned process boundary without acquiring or decoding media.
    await writeFile(worker, `#!/usr/bin/env node
const lines = require("node:readline").createInterface({ input: process.stdin });
(async () => {
  const input = lines[Symbol.asyncIterator]();
  const { action, privateResearchOrigin, pin } = JSON.parse((await input.next()).value);
  if (action !== "prepare_clip_audio" || !privateResearchOrigin || "VERA_RESEARCH_BEARER" in process.env) process.exit(2);
  process.stderr.write("request-research-credential\\n");
  const { bearer } = JSON.parse((await input.next()).value);
  if (!bearer || process.argv.some(arg => arg.includes(bearer))) process.exit(2);
  const result = await fetch(privateResearchOrigin + "/api/projects/" + pin.researchProjectId + "/clips/" + pin.clipId,
    { headers: { Authorization: "Bearer " + bearer } });
  process.exit(result.ok ? 5 : 2);
})();
`, { mode: 0o700 });
    const projectId = randomUUID();
    await expect(resolveResearchClipAudioSource({ catalog, authorizeTimelineProject: () => Promise.resolve() },
      { projectId, python: worker, cwd: dir, mediaRoot: dir, exportRoot: dir }, projectId, latest.projectId, latest.id, latest.version))
      .rejects.toMatchObject({ status: 403, message: "Research cut authorization was refused." });
    expect(issued.get(seen.at(-1)!.bearer)?.personId).toBe(editor.principalId);
    expect(seen.some(({ bearer }) => bearer === "ambient-host-bearer")).toBe(false);

    const oldToken = reads[0]!.bearer;
    const replay = () => fetch(url + "/api/projects", { headers: { Authorization: `Bearer ${oldToken}` } });
    generation.delete(editor.principalId);
    await db.query("UPDATE users SET admission_disabled=true, admission_generation=1 WHERE id=$1", [editor.principalId]);
    const count = seen.length;
    await expect(catalog.projects()).rejects.toMatchObject({ status: 403 });
    expect(seen).toHaveLength(count);
    expect((await replay()).status).toBe(403);

    generation.set(editor.principalId, "1");
    await db.query("UPDATE users SET admission_disabled=false WHERE id=$1", [editor.principalId]);
    expect((await replay()).status).toBe(403);
    await expect(catalog.projects()).rejects.toMatchObject({ status: 403 });
    const reenrolled = await access.researchFor(editor);
    expect(reenrolled).not.toBe(catalog);
    await expect(reenrolled.projects()).resolves.toHaveLength(1);
    expect(issued.get(seen.at(-1)!.bearer)).toMatchObject({ personId: editor.principalId, admissionGeneration: "1" });
  });
});
