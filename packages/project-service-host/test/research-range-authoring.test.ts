import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { handleResearchRange, isResearchRangeRoute } from "../src/research-range-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";
import { changedRange, loggedRange, researchRangeFixture } from "./research-range-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Fixture = Awaited<ReturnType<typeof researchRangeFixture>>;
interface Compare { revision: number; digest: string; kind: string }

describe("changed Research range routes", () => {
  let f: Fixture;
  beforeAll(async () => { f = await researchRangeFixture(); });
  afterAll(async () => { await f.stop(); });
  const json = async <T = Record<string, unknown>>(response: Response, status = 200) => {
    const body = await response.json() as T;
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body;
  };
  const at = (suffix = "") => `${f.path}/${f.occurrenceId}${suffix}`;
  const choice = (kind: "keep" | "update", expectedRevision: number, latest = 4) => ({ choice: kind,
    researchProjectId: loggedRange.projectId, clipId: loggedRange.id, expectedRevision, expectedClipVersion: 3,
    expectedLatestVersion: latest, ...(kind === "update" ? { clientMutationId: randomUUID() } : {}) });
  const previewBody = (side: "saved" | "changed", view: Compare) =>
    ({ side, revision: view.revision, digest: view.digest, savedVersion: 3, changedVersion: 4 });

  it("lists, compares, previews, keeps, uses and undoes one changed use", async () => {
    const before = await f.head();
    expect(await json(await f.browser(f.path))).toMatchObject({ available: true,
      occurrences: [{ occurrenceId: f.occurrenceId, state: "current" }, { occurrenceId: f.otherId, state: "current" }] });
    f.change();
    expect(await json(await f.browser(f.path))).toMatchObject({ occurrences: [
      { occurrenceId: f.occurrenceId, state: "update_available", pinnedVersion: 3 }, { state: "update_available" }] });
    const view = await json<Compare>(await f.browser(at()));
    // Exactly what Compare draws, and nothing else Research knows about the clip.
    expect(view).toEqual({ occurrenceId: f.occurrenceId, revision: 1, digest: before.digest, kind: "update_available",
      researchProjectId: loggedRange.projectId, clipId: loggedRange.id,
      saved: { clipVersion: 3, title: "Pilot boat at the breakwater", startMs: 24_000, endMs: 32_000 },
      changed: { clipVersion: 4, title: "Pilot boat at the breakwater", startMs: 134_000, endMs: 142_000 } });

    for (const side of ["saved", "changed"] as const) {
      const media = await f.browser(at("/preview"), previewBody(side, view));
      expect([media.status, media.headers.get("content-type")]).toEqual([200, "video/mp4"]);
      expect(Buffer.from(await media.arrayBuffer()).toString("ascii", 4, 8)).toBe("ftyp");
    }
    // The saved preview is this use's own trim; the changed one is the whole new range.
    expect((await readFile(join(f.mediaRoot, "previews"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as unknown))
      .toEqual([[3, 48, 144], [4, 0, 192]]);
    await json(await f.browser(at("/preview"), { ...previewBody("saved", view), revision: 0 }), 409);

    expect(await json(await f.browser(at(), choice("keep", 1)))).toMatchObject({ choice: "keep", unchanged: true });
    expect(await f.head()).toEqual(before);

    const used = await json<{ revision: number; digest: string; undoProof: string }>(await f.browser(at(), choice("update", 1)));
    const after = await f.head();
    expect([after.revision, used.revision, used.digest]).toEqual([2, 2, after.digest]);
    expect(after.document.activeDraft.blocks.at(-1)).toEqual(before.document.activeDraft.blocks.at(-1));

    const undo = { expectedRevision: 2, expectedDigest: used.digest, originalRevision: 1, undoProof: used.undoProof, clientMutationId: randomUUID() };
    // Only the signed revision can come back, and only while the head is exactly that Use.
    await json(await f.browser(`${f.path}/undo`, { ...undo, originalRevision: 0 }), 409);
    await json(await f.browser(`${f.path}/undo`, { ...undo, undoProof: "0".repeat(64) }), 409);
    expect((await f.head()).revision).toBe(2);
    expect(await json(await f.browser(`${f.path}/undo`, undo))).toMatchObject({ revision: 3, digest: before.digest });
    expect((await f.head()).document).toEqual(before.document);
    await json(await f.browser(`${f.path}/undo`, { ...undo, expectedRevision: 3, clientMutationId: randomUUID() }), 409);
  });

  it("prepares only the chosen version, without a revision, and names a cut a build refuses", async () => {
    f.change();
    const { revision } = await f.head();
    await json(await f.browser(at("/prepare"), { clipVersion: 4 }), 409);
    await json(await f.browser(at(), choice("update", revision)));
    await f.media("missing");
    await json(await f.browser(at("/prepare"), { clipVersion: 4 }), 404);
    await f.media("sound-first");
    expect(await json(await f.browser(at("/prepare"), { clipVersion: 4 }))).toEqual({ clipVersion: 4, buildable: false });
    await f.media("ok");
    expect(await json(await f.browser(at("/prepare"), { clipVersion: 4 }))).toEqual({ clipVersion: 4, buildable: true });
    await json(await f.browser(at("/prepare"), { clipVersion: 3 }), 409);
    expect((await f.head()).revision).toBe(revision + 1);
  });

  it("refuses stale and denied choices, discloses nothing, and changes nothing", async () => {
    const other = `${f.path}/${f.otherId}`;
    f.change();
    const before = await f.head();
    const view = await json<Compare>(await f.browser(other));
    f.change({ ...changedRange, version: 5 });
    await json(await f.browser(other, choice("update", before.revision)), 409);
    await json(await f.browser(other + "/preview", previewBody("changed", view)), 409);
    f.change();
    await json(await f.browser(other, choice("update", before.revision - 1)), 409);
    f.allow(false);
    for (const response of [await f.browser(f.path), await f.browser(other), await f.browser(other, choice("update", before.revision)),
      await f.browser(other, choice("keep", before.revision)), await f.browser(other + "/preview", previewBody("saved", view))]) {
      expect(await json(response, 403)).toEqual({ error: "action_not_allowed" });
    }
    f.allow(true);
    expect(await f.head()).toEqual(before);

    await f.makeViewer();
    expect(await json(await f.browser(other))).toMatchObject({ kind: "update_available" });
    expect((await f.browser(other + "/preview", previewBody("saved", view))).status).toBe(200);
    const reads = f.reads;
    await json(await f.browser(other, choice("update", before.revision)), 403);
    await json(await f.browser(other, choice("keep", before.revision)), 403);
    await json(await f.browser(other + "/prepare", { clipVersion: 4 }), 403);
    // A Viewer's choice never even reaches Research.
    expect(f.reads).toBe(reads);
    expect(await f.head()).toEqual(before);
  });
});

it("reports an unread Research as unknown and keeps account sessions read-only", async () => {
  const h = await accountFixture();
  try {
    const path = `/authoring/projects/${h.projectId}/research-choices`;
    // Without a Research read there is nothing to disclose, to a member or an outsider.
    for (const who of ["viewer", "outsider"]) {
      const listed = await h.request(path, who);
      expect([listed.status, await listed.json()]).toEqual([200, { available: false }]);
    }
    const refused = await h.request(`${path}/${randomUUID()}`, "editor", { method: "POST",
      headers: { "content-type": "application/json" }, body: "{}" });
    expect([refused.status, await refused.json()]).toEqual([403, { error: "write_session_required" }]);
  } finally { await h.stop(); }
});

it("matches only its own routes", () => {
  const base = `/projects/${randomUUID()}/research-choices`, id = randomUUID();
  expect([["", "GET"], [`/${id}`, "GET"], [`/${id}`, "POST"], [`/${id}/preview`, "POST"], [`/${id}/prepare`, "POST"], ["/undo", "POST"]]
    .every(([path, method]) => isResearchRangeRoute(base + path, method!))).toBe(true);
  expect([["", "POST"], ["/undo", "GET"], ["/undo/preview", "POST"], [`/${id}/preview`, "GET"], ["/choice", "POST"], [`/${id}`, "PUT"]]
    .some(([path, method]) => isResearchRangeRoute(base + path, method!))).toBe(false);
});

it("previews both versions and prepares the new one through the real media worker", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-range-real-")));
  try {
    const cwd = fileURLToPath(new URL("../../../", import.meta.url));
    const mediaRoot = join(root, "media"), exportRoot = join(root, "exports");
    await Promise.all([mkdir(mediaRoot), mkdir(exportRoot)]);
    const [pinned, latest] = [loggedRange, changedRange].map(snapshotResearchCandidateV2) as [
      ReturnType<typeof snapshotResearchCandidateV2>, ReturnType<typeof snapshotResearchCandidateV2>];
    const cuts = await Promise.all([pinned, latest].map(async (pin) => {
      const work = join(root, "v" + pin.clipVersion);
      await mkdir(work);
      const cut = await makeResearchBindingProofMedia(work, pin, randomUUID(), randomUUID());
      const manifest = join(cut.folder, pin.clipId + ".json");
      await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")) as object, clipVersion: pin.clipVersion }));
      await rename(cut.folder, join(exportRoot, `${pin.clipId}-v${pin.clipVersion}`));
      return cut;
    }));
    const row = researchOccurrence(860100);
    row.researchClip = pinned;
    row.frameBinding = cuts[0]!.binding;
    row.visualOnlyTiming.selectedSourceRange = { startFrame: 2, durationFrames: 4 };
    const projectId = randomUUID(), digest = "sha256:" + "a".repeat(64);
    let assessment: object = { kind: "update_available", pinned, latest, changedFields: [] };
    const send = (action: string, body: object) => {
      const path = `/projects/${projectId}/research-choices/${row.id}/${action}`;
      return handleResearchRange(new Request("http://127.0.0.1" + path, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), path, {
        origin: "http://127.0.0.1", authorization: "Bearer synthetic",
        projects: (request) => Promise.resolve(Response.json(request.url.endsWith("/document")
          ? { revision: 1, digest, document: { activeDraft: { blocks: [row] } } }
          : { projectId, revision: 1, digest, occurrenceId: row.id, location: { kind: "active_visual", rowId: row.id }, assessment })),
        media: { projectId, mediaRoot, exportRoot, cwd, python: process.env.VERA_PROOF_PYTHON ?? join(cwd, ".venv", "bin", "python") },
        authorizeEdit: () => Promise.resolve(), saveUndo: undefined, signUndo: () => "", verifyUndo: () => false,
      });
    };
    for (const side of ["saved", "changed"]) {
      const media = await send("preview", { side, revision: 1, digest, savedVersion: 3, changedVersion: 4 });
      expect([side, media.status, media.headers.get("content-type")]).toEqual([side, 200, "video/mp4"]);
    }
    assessment = { kind: "current", pinned: latest };
    const prepared = await send("prepare", { clipVersion: 4 });
    expect([prepared.status, await prepared.json()]).toEqual([200, { clipVersion: 4, buildable: true }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
