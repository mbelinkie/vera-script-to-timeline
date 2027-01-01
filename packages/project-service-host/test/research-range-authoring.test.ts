import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import type { OccurrenceMediaResolutionV2 } from "@vera/contracts/v2";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { handleResearchRange, isResearchRangeRoute, savedResearchUse, soundStartsTooEarlyForBuild } from "../src/research-range-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";
import { changedRange, loggedRange, researchRangeFixture, timedRange } from "./research-range-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Fixture = Awaited<ReturnType<typeof researchRangeFixture>>;
interface Compare { revision: number; digest: string; kind: string }

it("matches the build's signed one-source-frame early sound limit exactly", () => {
  type Map = OccurrenceMediaResolutionV2["sourceFrameMap"];
  const rational = (numerator: number, denominator = 1) => ({ numerator, denominator });
  const refuses = (rate: ReturnType<typeof rational>, video: ReturnType<typeof rational>,
    ...audio: ReturnType<typeof rational>[]) => soundStartsTooEarlyForBuild({
      sourceFrameMap: { decodedPackageFrameRate: rate, loggedTimeAtPackageFrameZero: video,
        sourceAudioStreamMappings: audio.map(loggedTimeAtPackageOrigin => ({ loggedTimeAtPackageOrigin })) } as Map,
    });
  const fps25 = rational(25), zero = rational(0);
  expect(refuses(fps25, zero, rational(-1, 25))).toBe(false);
  expect(refuses(fps25, zero, rational(-1921, 48000))).toBe(true);
  expect(refuses(fps25, zero, rational(-1919, 48000))).toBe(false);
  expect(refuses(fps25, zero, zero)).toBe(false);
  expect(refuses(fps25, zero)).toBe(false);
  expect(refuses(fps25, rational(7), rational(6))).toBe(false);
  expect(refuses(fps25, rational(1, 50), rational(-1, 50))).toBe(false);
  expect(refuses(fps25, rational(1, 50), rational(-961, 48000))).toBe(true);
  const ntsc = rational(24000, 1001);
  expect(refuses(ntsc, zero, rational(-1001, 24000))).toBe(false);
  expect(refuses(ntsc, zero, rational(-2003, 48000))).toBe(true);
  expect(refuses(fps25, zero, zero, rational(-1921, 48000))).toBe(true);
});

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

  it("moves a trimmed use to a version that only timed its words, with its new footage, in one save", async () => {
    const own = await researchRangeFixture();
    try {
      const before = await own.head(), path = `${own.path}/${own.occurrenceId}`;
      const listed = async () => (await json<{ occurrences: object[] }>(await own.browser(own.path))).occurrences[0];
      const save = (head: typeof before) => ({ savedVersion: 3, latestVersion: 4, expectedRevision: head.revision,
        expectedDigest: head.digest, clientMutationId: randomUUID() });
      // Another range, or moved edges under a trim, stays the person's choice.
      for (const other of [changedRange, timedRange(24_100, 31_900)]) {
        own.change(other);
        expect(await listed()).not.toHaveProperty("timed");
      }
      await json(await own.browser(`${path}/timed`, save(before)), 422);
      own.change(changedRange);
      await json(await own.browser(`${path}/timed`, save(before)), 409);

      own.change(timedRange());
      expect(await listed()).toMatchObject({ state: "update_available", timed: true, latestVersion: 4 });
      await own.media("missing");
      await json(await own.browser(`${path}/prepare`, { clipVersion: 4 }), 404);
      await json(await own.browser(`${path}/timed`, save(before)), 404);
      expect(await own.head()).toEqual(before);
      // Footage a build would refuse never replaces footage that works.
      await own.media("sound-too-early");
      await json(await own.browser(`${path}/timed`, save(before)), 422);
      await own.media("ok");
      await json(await own.browser(`${path}/prepare`, { clipVersion: 4 }));
      expect(await own.head()).toEqual(before);
      const saved = await json(await own.browser(`${path}/timed`, save(before)));
      const after = await own.head();
      expect(saved).toMatchObject({ revision: before.revision + 1, digest: after.digest });
      const old = savedResearchUse(before.document, own.occurrenceId)!, now = savedResearchUse(after.document, own.occurrenceId)!;
      expect(now.range).toEqual(old.range);
      expect(now.binding).toMatchObject({ clipVersion: 4, loggedStartFrame: 0, loggedEndFrame: 192 });
      expect(now.binding!.mediaReferenceId).not.toBe(old.binding!.mediaReferenceId);
      expect(savedResearchUse(after.document, own.otherId)).toEqual(savedResearchUse(before.document, own.otherId));
      // A repeated delivery answers with the same save.
      expect(await json(await own.browser(`${path}/timed`, save(before)))).toEqual(saved);
      expect((await own.head()).revision).toBe(after.revision);
    } finally { await own.stop(); }
  });

  it("only an editor’s explicit confirmation can acquire and adopt the exact missing timed cut", async () => {
    const own = await researchRangeFixture({ confirmFootage: true, singleUse: true });
    try {
      const before = await own.head(), path = `${own.path}/${own.occurrenceId}`;
      const timed = (confirm: boolean, clipId = loggedRange.id) => own.browser(path + "/timed", {
        savedVersion: 3, latestVersion: 4, expectedRevision: before.revision, expectedDigest: before.digest,
        clientMutationId: randomUUID(), ...(confirm && { authorizationConfirmed: true, researchProjectId: loggedRange.projectId, clipId }),
      });
      const prepare = () => own.browser(path + "/prepare", { clipVersion: 4 });
      own.change(timedRange());
      await own.media("missing");
      await json(await prepare(), 404);
      expect(await json(await own.browser(path))).not.toHaveProperty("footageConfirmation");

      own.change(timedRange(), "rights_basis_changed");
      expect(await json(await prepare(), 409)).toEqual({ error: "fresh_confirmation_required", reason: "rights_basis_changed" });
      await json(await timed(false), 404);
      await json(await timed(true, randomUUID()), 409);
      expect(own.cutRequests).toEqual([]);
      await own.setRole("viewer");
      await json(await prepare(), 403);
      await json(await timed(true), 403);
      expect(own.cutRequests).toEqual([]);
      expect(await own.head()).toEqual(before);
      await own.setRole("editor");

      own.replyToCut(503);
      await json(await timed(true), 503);
      expect(await own.head()).toEqual(before);
      own.replyToCut(200);
      await json(await timed(true));
      expect(own.cutRequests).toEqual(Array.from({ length: 2 }, () => ({
        path: `/api/projects/${loggedRange.projectId}/clips/cut`, authorization: "Bearer test-editor",
        body: { clipIds: [loggedRange.id], expectedClipVersion: 4, authorizationConfirmed: true },
      })));
      const after = await own.head();
      const use = savedResearchUse(after.document, own.occurrenceId)!;
      expect(after.revision).toBe(before.revision + 1);
      expect(await json(await own.browser(path))).toMatchObject({ kind: "current", saved: { clipVersion: 4 } });
      expect(use.binding?.clipVersion).toBe(4);
      expect(use.range).toEqual(savedResearchUse(before.document, own.occurrenceId)?.range);
    } finally { await own.stop(); }
  });

  it("moves a clip placed without footage to its timed version when no cut of it exists", async () => {
    const own = await researchRangeFixture({ noFootage: true });
    try {
      const before = await own.head();
      own.change(timedRange(24_100, 31_900));
      await own.media("missing");
      const { occurrences } = await json<{ occurrences: { occurrenceId: string; timed?: true }[] }>(await own.browser(own.path));
      expect(occurrences.find(item => item.occurrenceId === own.otherId)).toMatchObject({ timed: true });
      await json(await own.browser(`${own.path}/${own.otherId}/timed`, { savedVersion: 3, latestVersion: 4,
        expectedRevision: before.revision, expectedDigest: before.digest, clientMutationId: randomUUID() }));
      const after = await own.head(), row = after.document.activeDraft.blocks.at(-1)!;
      expect(row).toMatchObject({ id: own.otherId, researchClip: { clipVersion: 4 } });
      expect(row).not.toHaveProperty("frameBinding");
      expect(savedResearchUse(after.document, own.occurrenceId)).toEqual(savedResearchUse(before.document, own.occurrenceId));
    } finally { await own.stop(); }
  });

  it("signs a choice saved with its next move separately, and undoes it around a later save", async () => {
    f.change();
    const start = await f.head(), owner = f.host.actors.owner!, other = `${f.path}/${f.otherId}`;
    const put = async (document: typeof start.document) => await f.host.documents.putDocument(f.host.projectId, owner,
      { expectedRevision: (await f.head()).revision, clientMutationId: randomUUID(), document });
    const parked = structuredClone(start.document), clip = parked.activeDraft.blocks.pop()!;
    if (clip.type === "section") throw new Error("Expected the clip row");
    parked.stash = [{ id: randomUUID(), rows: [clip], supportingItems: [] }];
    await put(parked);
    const before = await f.head();
    const followUp = { choices: [], operations: [{ kind: "command", command: { kind: "place_stash_rows", rowIds: [clip.id],
      destination: { sectionId: null, afterRowId: parked.activeDraft.blocks.at(-1)!.id, beforeRowId: null } } }] };
    const used = await json<{ revision: number; digest: string; undoProof: string }>(
      await f.browser(other, { ...choice("update", before.revision), followUp }));
    const typed = structuredClone((await f.head()).document);
    Object.assign(typed.activeDraft.blocks[0]!, { notes: ["Someone else's note"] });
    await put(typed);
    const head = await f.head();
    const undo = { expectedRevision: head.revision, expectedDigest: head.digest, originalRevision: before.revision,
      undoProof: used.undoProof, clientMutationId: randomUUID() };
    // Its proof is for that saved digest only, and never works as a plain range Undo.
    await json(await f.browser(`${f.path}/undo`, undo), 409);
    await json(await f.browser(`${f.path}/undo`, { ...undo, expectedDigest: used.digest }), 409);
    await json(await f.browser(`${f.path}/undo`, { ...undo, savedDigest: head.digest }), 409);
    await json(await f.browser(`${f.path}/undo`, { ...undo, savedDigest: "x" }), 400);
    expect(await f.head()).toEqual(head);
    await json(await f.browser(`${f.path}/undo`, { ...undo, savedDigest: used.digest }));
    const undone = (await f.head()).document;
    expect(undone.stash).toEqual(before.document.stash);
    expect(undone.activeDraft.blocks[0]).toEqual(typed.activeDraft.blocks[0]);
    expect(undone.activeDraft.blocks).toHaveLength(before.document.activeDraft.blocks.length);

    // A plain choice's proof (#84) cannot be passed off as one saved with a move.
    await put(start.document);
    const { revision } = await f.head();
    const plain = await json<typeof used>(await f.browser(other, choice("update", revision)));
    const plainUndo = { expectedRevision: plain.revision, expectedDigest: plain.digest, originalRevision: revision,
      undoProof: plain.undoProof, clientMutationId: randomUUID() };
    await json(await f.browser(`${f.path}/undo`, { ...plainUndo, savedDigest: plain.digest }), 409);
    await json(await f.browser(`${f.path}/undo`, plainUndo));
  });

  it("prepares only the chosen version, without a revision, and names a cut a build refuses", async () => {
    f.change();
    const { revision } = await f.head();
    await json(await f.browser(at("/prepare"), { clipVersion: 4 }), 409);
    await json(await f.browser(at(), choice("update", revision)));
    await f.media("missing");
    await json(await f.browser(at("/prepare"), { clipVersion: 4 }), 404);
    await f.media("sound-first");
    expect(await json(await f.browser(at("/prepare"), { clipVersion: 4 }))).toEqual({ clipVersion: 4, buildable: true });
    await f.media("sound-too-early");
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
  });

  it("lets a Researcher and a Viewer compare and preview, and refuses every write, even a signed Undo", async () => {
    const other = `${f.path}/${f.otherId}`;
    f.change();
    // The Editor's own Use, whose Undo is valid until the role changes.
    const { revision } = await f.head();
    const used = await json<{ revision: number; digest: string; undoProof: string }>(await f.browser(other, choice("update", revision)));
    const undo = { expectedRevision: used.revision, expectedDigest: used.digest, originalRevision: revision,
      undoProof: used.undoProof, clientMutationId: randomUUID() };
    f.change({ ...changedRange, version: 5 });
    await copyFile(join(f.mediaRoot, "v4.mp4"), join(f.mediaRoot, "v5.mp4"));
    const next = (kind: "keep" | "update") => ({ ...choice(kind, used.revision, 5), expectedClipVersion: 4 });
    const before = await f.head();
    for (const role of ["researcher", "viewer"] as const) {
      await f.setRole(role);
      expect(await json(await f.browser(f.path))).toMatchObject({ available: true });
      const view = await json<Compare>(await f.browser(other));
      expect(view.kind).toBe("update_available");
      expect((await f.browser(other + "/preview", { ...previewBody("changed", view), savedVersion: 4, changedVersion: 5 })).status).toBe(200);
      // Use left this clip untrimmed and unbound, like one just added from the Library: its saved preview is the whole cut.
      expect((await f.browser(other + "/preview", { ...previewBody("saved", view), savedVersion: 4, changedVersion: 5 })).status).toBe(200);
      expect((await readFile(join(f.mediaRoot, "previews"), "utf8")).trim().split("\n").at(-1)).toBe("[4,0,192]");
      // It still says no when that version's cut is gone, or the person may not read it.
      const whole = { ...previewBody("saved", view), savedVersion: 4, changedVersion: 5 };
      await f.media("missing");
      expect(await json(await f.browser(other + "/preview", whole), 404)).toEqual({ error: "research_media_unavailable" });
      await f.media("ok");
      f.allow(false);
      expect(await json(await f.browser(other + "/preview", whole), 403)).toEqual({ error: "action_not_allowed" });
      f.allow(true);
      const reads = f.reads;
      for (const [path, body] of [[other, next("update")], [other, next("keep")],
        [other + "/prepare", { clipVersion: 4 }], [`${f.path}/undo`, undo]] as const) {
        expect(await json(await f.browser(path, body), 403), `${role} ${path}`).toEqual({ error: "action_not_allowed" });
      }
      // None of them even reaches Research.
      expect(f.reads, role).toBe(reads);
      expect(await f.head(), role).toEqual(before);
    }
    // The same Undo is accepted once the role allows it, so the refusals were about the role.
    await f.setRole("editor");
    await json(await f.browser(`${f.path}/undo`, undo));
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

it("refuses a signed-in Researcher or Viewer every range write, directly and with an Editor's open lease", async () => {
  let reads = 0;
  const h = await accountFixture(false, undefined, { readCurrentClip: () => { reads++; return Promise.reject(new Error("synthetic")); } });
  try {
    await h.addResearcher();
    const id = randomUUID(), path = `/projects/${h.projectId}/research-choices`;
    const body = { choice: "update", researchProjectId: loggedRange.projectId, clipId: loggedRange.id, expectedRevision: 0,
      expectedClipVersion: 3, expectedLatestVersion: 4, clientMutationId: randomUUID() };
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const direct = (who: string) => fetch(`${h.origin}/v1${path}/choice`, { method: "POST",
      headers: { authorization: h.bearers[who]!, "content-type": "application/json" }, body: JSON.stringify({ ...body, occurrenceId: id }) });
    for (const who of ["researcher", "viewer"]) {
      expect((await direct(who)).status, who).toBe(403);
      for (const suffix of [`/${id}`, `/${id}/prepare`, "/undo"]) {
        for (const held of [undefined, lease]) {
          const response = await h.request(`/authoring${path}${suffix}`, who, { method: "POST", body: JSON.stringify(body),
            headers: { "content-type": "application/json", ...(held && { "x-vera-write-session": held }) } });
          expect(response.status, `${who} ${suffix} ${held ? "with" : "without"} a lease`).toBe(403);
        }
      }
    }
    expect(reads).toBe(0);
    // An Editor gets past the permission check, as far as asking Research.
    expect((await direct("editor")).status).toBe(503);
    expect(reads).toBe(1);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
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
    // A clip added from the Library has neither until the writer trims it.
    delete row.frameBinding;
    delete row.visualOnlyTiming.selectedSourceRange;
    const unbound = await send("preview", { side: "saved", revision: 1, digest, savedVersion: 3, changedVersion: 4 });
    expect([unbound.status, unbound.headers.get("content-type")]).toEqual([200, "video/mp4"]);
    assessment = { kind: "current", pinned: latest };
    const prepared = await send("prepare", { clipVersion: 4 });
    expect([prepared.status, await prepared.json()]).toEqual([200, { clipVersion: 4, buildable: true }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("finds a stashed Research use's exact saved frame binding and trim", async () => {
  const row = researchOccurrence(865000);
  const seed = JSON.parse(await readFile(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as {
      document: import("@vera/contracts/v2").ScriptDocumentV2;
    };
  const document = seed.document;
  document.activeDraft.blocks = [];
  document.stash = [{ id: randomUUID(), rows: [row], supportingItems: [] }];
  expect(savedResearchUse(document, row.id)).toEqual({
    binding: row.frameBinding, range: row.visualOnlyTiming.selectedSourceRange,
  });
  expect(savedResearchUse(document, randomUUID())).toBeNull();
});
