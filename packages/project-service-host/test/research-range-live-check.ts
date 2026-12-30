/**
 * #688: Compare, Keep, Update and Prep Media against the real Research services.
 *
 *   VERA_RESEARCH_CHECKOUT=/path/to/vera-research-video-clips \
 *     npm run smoke:research-range:live --workspace @vera/project-service-host --silent
 *
 * Both products run on loopback with empty throwaway databases, synthetic people and
 * generated media. See scripts/disposable-research.mjs for the one replaced part (the download).
 */
import assert from "node:assert/strict";
import { execFile, fork, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { presentAttachedFootageForSortingV2, snapshotResearchCandidateV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { ResearchLoggedCandidateInputV2 } from "@vera/contracts/authoring-v2";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import type { NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { createResearchClipOccurrenceV2 } from "../../contracts/src/authoring-v2-research-snapshot.js";
import { researchNestedNote, researchNote } from "../../contracts/test/issue-367-fixture.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import { loadResearchReaders } from "../src/research-readers.js";
import { accountFixture } from "./account-fixture.js";
import { checkDeliveredSync, makeSyncSources, prepareForBuild } from "./research-range-prep.js";

type Person = { userId: string; bearer: string };
interface Research {
  catalogOrigin: string; researchOrigin: string; exportRoot: string; projectId: string;
  video: Record<string, unknown>; ranges: Array<{ selection: { exportStartMs: number; exportEndMs: number } }>;
  syncCases: Array<{ rate: string; startMs: number; early: boolean; video: Record<string, unknown>; saved: object; revised: object }>;
  people: Record<"owner" | "editor" | "viewer", Person>;
}
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const qaIssuer = "urn:vera:stt:development-qa";

async function startResearch(checkout: string, root: string, syncSources: string) {
  const child: ChildProcess = fork(fileURLToPath(new URL("../../../scripts/disposable-research.mjs", import.meta.url)),
    [checkout, root, syncSources], { cwd: checkout, execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const message = async <T>(): Promise<T> => {
    const [value] = await Promise.race([once(child, "message"),
      once(child, "exit").then(() => { throw new Error("Disposable Research stopped"); })]) as [T];
    return value;
  };
  return {
    ...(await message<{ ready: Research }>()).ready,
    setDownloads: async (works: boolean) => {
      const reply = message<{ downloads: number }>();
      child.send(works ? "downloads-work" : "downloads-fail");
      return (await reply).downloads;
    },
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = once(child, "exit");
      child.send("stop");
      await exited;
    },
  };
}

/** Mean brightness of the first decoded frame; the synthetic source brightens with time. */
async function firstFrameSecond(path: string): Promise<number> {
  const { stdout } = await promisify(execFile)("ffmpeg", ["-v", "error", "-nostdin", "-i", path,
    "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { encoding: "buffer" });
  const luma = stdout.subarray(0, 64 * 64);
  return (luma.reduce((sum, value) => sum + value, 0) / luma.length - 20) / 30;
}

export async function runResearchRangeLiveCheck(checkout: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-range-live-")));
  const cleanups: Array<() => Promise<unknown>> = [() => rm(root, { recursive: true, force: true })];
  try {
    const sync = await makeSyncSources(join(root, "sync-sources"));
    const syncPath = join(root, "sync-sources.json");
    await writeFile(syncPath, JSON.stringify(sync));
    const research = await startResearch(checkout, root, syncPath);
    cleanups.push(research.stop);
    const { owner, editor } = research.people;
    const [originalRange, revisedRange, offFrameRange, shortRange] = research.ranges;

    // Research side: every action uses its own HTTP API and access rules.
    const call = async (person: Person, method: string, path: string, body?: unknown, base = research.catalogOrigin) => {
      const response = await fetch(base + path, { method, headers: { authorization: `Bearer ${person.bearer}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : null) as never };
    };
    const ok = async <T>(...args: Parameters<typeof call>): Promise<T> => {
      const result = await call(...args);
      assert(result.status >= 200 && result.status < 300, `${args[1]} ${args[2]}: ${result.status}`);
      return result.body;
    };
    const project = `/api/projects/${research.projectId}`;
    const admit = async () => {
      const { handle } = await ok<{ handle: string }>(editor, "GET", "/api/session/profile");
      const invitation = await ok<{ id: string; version: number }>(owner, "POST", project + "/invitations",
        { handle, role: "editor", idempotencyKey: randomUUID(), expiresInDays: 7 });
      await ok(editor, "PATCH", "/api/project-invitations/" + invitation.id,
        { decision: "accept", expectedVersion: invitation.version, idempotencyKey: randomUUID() });
    };
    const remove = async () => {
      const members = await ok<Array<{ userId: string; version: number }>>(owner, "GET", project + "/members");
      const member = members.find(({ userId }) => userId === editor.userId)!;
      await ok(owner, "DELETE", `${project}/members/${editor.userId}`, { expectedVersion: member.version });
    };
    await admit();
    const first = await ok<ResearchLoggedCandidateInputV2>(owner, "POST", project + "/clips", {
      idempotencyKey: randomUUID(), video: research.video, ...originalRange, notes: "Synthetic", tags: [] });
    const clipPath = `${project}/clips/${first.id}`;
    const revise = (expectedVersion: number, range = revisedRange) => ok<ResearchLoggedCandidateInputV2>(owner, "POST",
      clipPath + "/range-revisions", { expectedVersion, ...range });
    const pinned = snapshotResearchCandidateV2(first);
    await ok(editor, "POST", project + "/clips/cut",
      { clipIds: [first.id], authorizationConfirmed: true, expectedClipVersion: first.version }, research.researchOrigin);

    // Timeline side. Its readers file holds one credential per person; the Viewer's
    // is valid, but that person was never admitted to the Research project.
    const readersPath = join(root, "research-readers.json");
    await writeFile(readersPath, JSON.stringify({ version: 1, readers: (["editor", "viewer"] as const).map(subject =>
      ({ issuer: qaIssuer, subject, bearer: research.people[subject].bearer })) }), { mode: 0o600 });
    const build = join(root, "build");
    const mediaRoot = join(build, "project", "Media");
    await mkdir(mediaRoot, { recursive: true });
    const media = (projectId: string): ResearchMediaConfig => ({ projectId, mediaRoot, exportRoot: research.exportRoot,
      cwd: repository, python: process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python") });
    const host = await accountFixture(false, undefined, undefined,
      { catalog: createResearchClient({ bearer: editor.bearer, url: research.catalogOrigin }), media },
      undefined, undefined, undefined, undefined, false,
      { readers: await loadResearchReaders(readersPath, repository), url: research.catalogOrigin });
    cleanups.push(host.stop);

    const head = () => host.documents.getDocument(host.projectId, host.actors.owner!);
    const history = async () => (await host.documents.listDocumentRevisions(host.projectId, host.actors.owner!)).revisions;
    type Head = Awaited<ReturnType<typeof head>>;
    const save = async (edit: (document: ScriptDocumentV2) => void) => {
      const { document, revision } = await head();
      edit(document);
      const validation = validateScriptDocumentV2(document);
      assert.equal(validation.valid, true, JSON.stringify(validation));
      await host.documents.putDocument(host.projectId, host.actors.owner!,
        { expectedRevision: revision, clientMutationId: randomUUID(), document });
    };

    // Two spoken rows use the same clip: a clip placed on the words, and an attached note.
    const unresolved = createResearchClipOccurrenceV2({ rowId: randomUUID(), payloadId: randomUUID(),
      orderKey: "a", candidate: first });
    const words = researchNestedNote(0x688100);
    words.overlayEvents = [];
    const visual = (document: ScriptDocumentV2, row = 0): NarratedVisualPayloadV2 => {
      const slot = (document.activeDraft.blocks[row] as NarrationBlockV2).primaryVisualSequence!.slots[0]!;
      assert(slot.kind === "content" && slot.payload.kind === "visual");
      return slot.payload;
    };
    const sibling = researchNote(0x688200);
    delete sibling.plainDirection;
    for (const token of sibling.tokens) token.spoken = true;
    sibling.attachedFootage = { clip: unresolved };
    sibling.stashOrigin = { kind: "note", returnEligible: true, parentRowId: null, sectionId: null,
      afterSiblingRowId: null, beforeSiblingRowId: null };
    assert.equal(presentAttachedFootageForSortingV2(sibling), true);
    words.orderKey = "a";
    sibling.orderKey = "b";
    await save(document => {
      document.activeDraft.blocks = [words, sibling];
      visual(document).researchClip = structuredClone(pinned);
    });
    const useId = visual((await head()).document).payloadId;

    const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: host.origin,
      "content-type": "application/json" };
    const enrolled = await fetch(host.origin + "/authoring/session",
      { method: "POST", headers: { ...headers, "x-vera-launch": host.host.authoringLaunchCode! } });
    const { sessionProof } = await enrolled.json() as { sessionProof: string };
    const bind = async (selector: object, saved: Head) => fetch(host.origin + "/authoring/research-media", {
      method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, body: JSON.stringify({
        timelineProjectId: host.projectId, ...selector, action: "bind", expectedRevision: saved.revision,
        expectedDigest: saved.digest, expectedRowEditRevision: saved.document.rowEditRevision ?? 0 }) });
    for (const selector of [{ payloadId: useId }, { clipRowId: unresolved.id }]) {
      const bound = await bind(selector, await head());
      assert.equal(bound.status, 200, await bound.text());
    }
    await save(document => {
      visual(document).selectedSourceRange = { startFrame: 6, durationFrames: 14 };
      visual(document).sourceUsage = { sourceInFrame: 6 };
    });
    const saved = await head();
    const savedHistory = await history();
    assert.equal(visual(saved.document).frameBinding?.clipVersion, first.version);
    const untouched = async () => {
      assert.deepEqual(await head(), saved);
      assert.deepEqual(await history(), savedHistory);
    };

    const choices = `${host.origin}/v1/projects/${host.projectId}/research-choices`;
    const api = async (who: string, path: string, body?: unknown) => {
      const response = await fetch(choices + path, { method: body ? "POST" : "GET",
        headers: { authorization: host.bearers[who]!, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() as unknown };
    };
    const compare = (who = "editor") => api(who, "/compare?occurrenceId=" + useId);
    const choose = (choice: "keep" | "update", latest: number, who = "editor",
      use = { id: useId, clip: first, revision: saved.revision }) => api(who, "/choice", {
      choice, occurrenceId: use.id, researchProjectId: research.projectId, clipId: use.clip.id,
      expectedRevision: use.revision, expectedClipVersion: use.clip.version, expectedLatestVersion: latest,
      ...(choice === "update" ? { clientMutationId: randomUUID() } : {}) });
    const refusedAs = async (result: Awaited<ReturnType<typeof api>>, status: number, error: string) => {
      assert.deepEqual(result, { status, body: { error } });
      await untouched();
      return error;
    };
    const compares = async (latest: ResearchLoggedCandidateInputV2) => {
      const { status, body } = await compare();
      assert.equal(status, 200);
      const { assessment } = body as { assessment: { changedFields: string[] } };
      assert(assessment.changedFields.includes("loggedSelection"));
      assert.deepEqual(assessment, { kind: "update_available", pinned, latest: snapshotResearchCandidateV2(latest),
        changedFields: assessment.changedFields });
      await untouched();
    };

    // Compare shows the exact two versions. Keep saves nothing new.
    const second = await revise(first.version);
    await compares(second);
    const kept = await choose("keep", second.version);
    assert.equal(kept.status, 200);
    await untouched();

    // Research moves on, or withdraws access, between Compare and the choice.
    const third = await revise(second.version, originalRange);
    const stale = await refusedAs(await choose("update", second.version), 409, "version_conflict");
    const latest = await revise(third.version);
    await compares(latest);
    await remove();
    const revoked = await refusedAs(await choose("update", latest.version), 403, "action_not_allowed");
    await refusedAs(await choose("keep", latest.version), 403, "action_not_allowed");
    await refusedAs(await compare(), 403, "action_not_allowed");
    // Timeline still admits this editor, and Research still admits nobody else.
    const unauthorized = [
      await refusedAs(await compare("viewer"), 403, "action_not_allowed"),
      await refusedAs(await choose("update", latest.version, "viewer"), 403, "action_not_allowed"),
      await refusedAs(await compare("outsider"), 403, "action_not_allowed"),
    ];
    await admit();

    const chosen = await choose("update", latest.version);
    assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
    const updated = await head();
    assert.equal(updated.revision, saved.revision + 1);
    assert.deepEqual(visual(updated.document).researchClip, snapshotResearchCandidateV2(latest));
    for (const key of ["frameBinding", "selectedSourceRange"] as const) assert(!(key in visual(updated.document)));
    assert.equal(visual(updated.document).sourceUsage, null);
    assert.deepEqual(updated.document.activeDraft.blocks[1], saved.document.activeDraft.blocks[1]);
    const placement = (document: ScriptDocumentV2) => document.activeDraft.blocks.map(block => {
      assert(block.type === "narration");
      return [block.id, block.orderKey, block.tokens, block.primaryVisualSequence!.slots.map(slot =>
        slot.kind === "content" && [slot.id, slot.boundaryBefore, slot.relation, slot.playoutPolicy])];
    });
    assert.deepEqual(placement(updated.document), placement(saved.document));

    // Prep Media asks the real Research cutter for exactly the updated version.
    const prepare = (document = updated.document, wordMs = 250) => prepareForBuild({ root: build, document, wordMs, acquire: {
      researchOrigin: research.researchOrigin, catalogOrigin: research.catalogOrigin, exportRoot: research.exportRoot,
    } }, editor.bearer);
    const prepRefusal = async (pattern: RegExp) => {
      const failed = await prepare();
      assert(failed.error !== undefined);
      assert.match(failed.error, pattern);
      assert.deepEqual([failed.acquired, failed.handoffs], [[latest.version], 0]);
      assert.deepEqual(await head(), updated);
      return failed.error;
    };
    await research.setDownloads(false);
    const downloadFailed = await prepRefusal(/^RESEARCH_MEDIA_UNRESOLVED: .* needs its verified project cut$/u);
    await research.setDownloads(true);
    await remove();
    const accessFailed = await prepRefusal(/authorization was refused/u);
    await admit();

    // The same saved Update is enough for the retry.
    const prepared = await prepare();
    assert(prepared.error === undefined, prepared.error);
    assert.deepEqual([prepared.acquired, prepared.scriptUntouched], [[latest.version], true]);
    assert.deepEqual(await head(), updated);
    assert.deepEqual(placement(prepared.document), placement(updated.document));
    assert.deepEqual(prepared.document.activeDraft.blocks[1], updated.document.activeDraft.blocks[1]);
    assert.deepEqual(prepared.resolutions.map(item => item.sourceSnapshot.version).sort(), [first.version, latest.version]);
    const built = prepared.events.filter(event => event.kind === "primary_visual").map(event =>
      ({ row: event.provenance.blockId, source: event.sourceRange, record: event.recordRange }));
    // 0.5 s of narration at 23.976 fps is 12 frames; each row keeps its own place.
    assert.deepEqual(built.map(({ row, record }) => [row, record]), [
      [words.id, { startFrame: 0, endFrame: 12 }], [sibling.id, { startFrame: 12, endFrame: 24 }]]);
    assert.deepEqual(built[0]!.source, { startFrame: 0, endFrame: 12 });

    // The picture itself starts at the revised moment, not the old one.
    const cutSecond = async (version: number) => {
      const folder = join(mediaRoot, "Research Clips", first.id, String(version));
      const [digest] = (await readdir(folder)).filter(name => !name.startsWith("."));
      return firstFrameSecond(join(folder, digest!, first.id + ".mp4"));
    };
    const [oldSecond, newSecond] = [await cutSecond(first.version), await cutSecond(latest.version)];
    const startOf = (clip: ResearchLoggedCandidateInputV2) =>
      snapshotResearchCandidateV2(clip).loggedSelection.exportStartMs / 1000;
    assert(Math.abs(newSecond - startOf(latest)) < 0.1, `new cut starts at ${newSecond}`);
    assert(Math.abs(oldSecond - startOf(first)) < 0.1, `old cut starts at ${oldSecond}`);
    assert(startOf(latest) - startOf(first) > 0.5);
    const reused = await prepare();
    assert(reused.error === undefined, reused.error);
    assert.deepEqual([reused.acquired, reused.events], [[], prepared.events]);

    // The editor's own background preparation reaches the same media, in one revision.
    const bound = await bind({ payloadId: useId }, updated);
    assert.equal(bound.status, 200, await bound.text());
    const after = await head();
    assert.equal(after.revision, updated.revision + 1);
    assert.deepEqual(visual(after.document).frameBinding, visual(prepared.document).frameBinding);
    assert.deepEqual(after.document.activeDraft.blocks[1], saved.document.activeDraft.blocks[1]);

    // When a range starts between two frames, Research's cut opens with sound up to one
    // frame before its first picture. It builds the same way in every kind of placement.
    const offFrame = await ok<ResearchLoggedCandidateInputV2>(owner, "POST", project + "/clips", {
      idempotencyKey: randomUUID(), video: research.video, ...offFrameRange, notes: "Synthetic", tags: [] });
    const onWords = structuredClone(updated.document);
    visual(onWords).researchClip = snapshotResearchCandidateV2(offFrame);
    const standalone = structuredClone(updated.document);
    standalone.activeDraft.blocks = [createResearchClipOccurrenceV2({ rowId: randomUUID(), payloadId: randomUUID(),
      orderKey: "a", candidate: offFrame })];
    // The whole cut builds too, though its last picture can outlast its sound (#1964).
    const wholeCut = await prepare(standalone);
    assert(wholeCut.error === undefined, wholeCut.error);
    const narrated = await prepare(onWords);
    assert(narrated.error === undefined, narrated.error);
    const [clip] = standalone.activeDraft.blocks;
    const { frameBinding } = visual(narrated.document);
    assert(clip?.type === "visual_only" && clip.payload.kind === "visual" && frameBinding);
    clip.frameBinding = frameBinding;
    clip.payload.pictureKind = "clip";
    clip.payload.source = { kind: "media_reference", mediaReferenceId: frameBinding.mediaReferenceId };
    clip.visualOnlyTiming.selectedSourceRange = { startFrame: 0, durationFrames: 25 };
    const alone = await prepare(standalone);
    assert(alone.error === undefined, alone.error);
    const [narratedLead, aloneLead] = [narrated, alone].map(({ resolutions }) => {
      const map = resolutions.find(item => item.sourceSnapshot.snapshotId === offFrame.id)!.sourceFrameMap;
      return map.sourceAudioStreamMappings[0]!.loggedTimeAtPackageOrigin;
    });
    // At 25 fps the lead is exactly one frame: the most the build inputs accept.
    assert.deepEqual([narratedLead, aloneLead], Array(2).fill({ numerator: -1, denominator: 25 }));

    // A new range shorter than its narration: saving it is allowed, building it is refused.
    // One 0.4 s word against 0.5 s of narration.
    const short = await revise(latest.version, shortRange);
    const shortened = await choose("update", short.version, "editor",
      { id: useId, clip: latest, revision: after.revision });
    assert.equal(shortened.status, 200, JSON.stringify(shortened.body));
    const shortHead = await head();
    const inputsFolder = join(mediaRoot, "Build Inputs");
    const inputsBefore = await readdir(inputsFolder, { recursive: true });
    const tooShort = await prepare(shortHead.document);
    assert.equal(tooShort.error, 'SOURCE_INSUFFICIENT: The range used from "Synthetic range clip" is shorter than ' +
      "the narration it covers. Use a longer range or shorten the narration.");
    assert.deepEqual(await head(), shortHead);
    assert.deepEqual(await readdir(inputsFolder, { recursive: true }), inputsBefore);

    // The 18 combinations of start time and frame rate from #1962, half with early sound.
    // Each is its own clip, revised in Research and updated here; then one build packages all.
    const uses: Array<Research["syncCases"][number] & { row: NarrationBlockV2; id: string; version: number;
      logged: ResearchLoggedCandidateInputV2 }> = [];
    for (const [index, item] of research.syncCases.entries()) {
      const logged = await ok<ResearchLoggedCandidateInputV2>(owner, "POST", project + "/clips", {
        idempotencyKey: randomUUID(), video: item.video, ...item.saved, notes: "Synthetic", tags: [] });
      const row = researchNestedNote(0x689000 + index * 0x100);
      row.overlayEvents = [];
      row.orderKey = String.fromCharCode(97 + index);
      const slot = row.primaryVisualSequence!.slots[0]!;
      assert(slot.kind === "content" && slot.payload.kind === "visual");
      slot.payload.researchClip = snapshotResearchCandidateV2(logged);
      uses.push({ ...item, row, logged, id: slot.payload.payloadId, version: 0 });
    }
    await save(document => { document.activeDraft.blocks = uses.map(({ row }) => row); });
    for (const [index, use] of uses.entries()) {
      const before = await head();
      const revised = await ok<ResearchLoggedCandidateInputV2>(owner, "POST",
        `${project}/clips/${use.logged.id}/range-revisions`, { expectedVersion: use.logged.version, ...use.revised });
      use.version = revised.version;
      const result = await choose("update", revised.version, "editor",
        { id: use.id, clip: use.logged, revision: before.revision });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const { document } = await head();
      assert.deepEqual(visual(document, index).researchClip, snapshotResearchCandidateV2(revised));
      const others = (blocks: ScriptDocumentV2["activeDraft"]["blocks"]) => blocks.filter(({ id }) => id !== use.row.id);
      assert.deepEqual(others(document.activeDraft.blocks), others(before.document.activeDraft.blocks));
    }
    const syncHead = await head();
    // 1.8 s of narration over each 2 s range. The updated uses build as saved, then with
    // their sound on, which the script allows only once a clip has its media.
    const silent = await prepare(syncHead.document, 900);
    assert(silent.error === undefined, silent.error);
    assert.deepEqual(silent.acquired, uses.map(({ version }) => version));
    assert.deepEqual(await head(), syncHead);
    const withSound = structuredClone(silent.document);
    for (const index of uses.keys()) visual(withSound, index).audioPolicy = "quiet";
    const synced = await prepare(withSound, 900);
    assert(synced.error === undefined, synced.error);
    assert.deepEqual(synced.acquired, []);
    const pictures = (events: typeof synced.events) => events.filter(({ kind }) => kind === "primary_visual")
      .map(({ provenance, sourceRange, recordRange }) => [provenance.blockId, sourceRange, recordRange]);
    assert.deepEqual(pictures(synced.events), pictures(silent.events));
    const delivered = await checkDeliveredSync({ prepared: synced.prepared, root: join(root, "sync-package"),
      clickFrames: sync.clickFrames, clips: uses.map(({ row, logged, version, rate, startMs, early }) => ({
        rowId: row.id, rate, startMs, early,
        cut: join(research.exportRoot, `${logged.id}-v${version}`, logged.id + ".mp4") })) });
    assert.deepEqual([delivered.clips, delivered.early], [18, 9]);

    // #2191: the very same versioned 25 fps cut that just compiled, packaged and
    // passed decoded sync must not receive the obsolete card warning.
    const exact = uses.find(item => item.rate === "25" && item.early);
    assert(exact, "25 fps early-cut fixture is required");
    const resolution = synced.resolutions.find(item =>
      item.sourceSnapshot.snapshotId === exact.logged.id && item.sourceSnapshot.version === exact.version);
    assert(resolution, "same versioned cut must be in the sound-on build");
    const cut = join(research.exportRoot, `${exact.logged.id}-v${exact.version}`, exact.logged.id + ".mp4");
    const contentHash = "sha256:" + createHash("sha256").update(await readFile(cut)).digest("hex");
    assert.equal(resolution.sourceSnapshot.contentHash, contentHash);
    assert.deepEqual(resolution.sourceFrameMap.sourceAudioStreamMappings[0]!.loggedTimeAtPackageOrigin,
      { numerator: -1, denominator: 25 });
    assert.deepEqual(resolution.sourceFrameMap.decodedPackageFrameRate, { numerator: 25, denominator: 1 });
    const beforeCard = await head();
    const beforeCardHistory = await history();
    const card = await fetch(host.origin + "/authoring/projects/" + host.projectId +
      "/research-choices/" + exact.id + "/prepare", {
      method: "POST", headers: { ...headers, "x-vera-session": sessionProof },
      body: JSON.stringify({ clipVersion: exact.version }),
    });
    assert.deepEqual([card.status, await card.json()], [200, { clipVersion: exact.version, buildable: true }]);
    assert.deepEqual(await head(), beforeCard);
    assert.deepEqual(await history(), beforeCardHistory);

    return {
      services: "real Research API and cutter, real Timeline host, synthetic media",
      compare: { pinnedVersion: first.version, latestVersion: latest.version, scriptUntouched: true },
      keep: { revisions: 0 },
      update: { revisions: 1, otherUseUntouched: true },
      refused: { staleRevision: stale, revokedInResearch: revoked, unauthorized: [...new Set(unauthorized)] },
      prepMedia: { cutStartsAtSecond: Number(newSecond.toFixed(1)), oldCutStartsAtSecond: Number(oldSecond.toFixed(1)),
        sourceFrames: built[0]!.source, timelineFrames: built[0]!.record },
      prepRefused: { downloadFailed, accessFailed },
      rangeStartsBetweenFrames: { onNarration: "built", standalone: "built", wholeCut: "built", soundLeadsByFrames: 1 },
      newRangeShorterThanNarration: { refused: tooShort.error, scriptUntouched: true, buildInputsWritten: 0 },
      updatedRangesInSync: delivered,
      oneFrameLeadCard: { clipId: exact.logged.id, clipVersion: exact.version, contentHash, buildable: true,
        extraRevisions: 0 },
      retry: { reusedSavedUpdate: true, extraRevisions: 0, secondRunFetched: reused.acquired.length },
    };
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const checkout = process.env.VERA_RESEARCH_CHECKOUT;
  if (!checkout) throw new Error("Set VERA_RESEARCH_CHECKOUT to a Research checkout with its packages installed.");
  process.stdout.write(JSON.stringify(await runResearchRangeLiveCheck(realpathSync(checkout))) + "\n");
}
