// Test-only TL1107 few scene. The project is independent of the shared seed;
// all rows use the saved v2 contract, including gaps and canonical Stash order.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const entity = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const heading = (n, title) => ({ type: "section", id: entity(n), orderKey: `section-${n}`, title, version: 1 });
export function narration(n, text) {
  return { type: "narration", id: entity(n), orderKey: `row-${n}`, text, version: 1,
    tokens: [...text.matchAll(/\S+/gu)].map((match, i) => ({ id: entity(n * 100 + i + 1),
      value: match[0], startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: entity(n * 100 + 90), version: 1, slots: [{
      id: entity(n * 100 + 91), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] };
}

export function z68FixtureDocument({ projectId = randomUUID(), documentId = randomUUID() } = {}) {
  const signal = heading(10, "Why the Signal Changes"), evidence = heading(20, "Following the Evidence");
  const closing = heading(30, "Closing the Loop"), deletedNotebook = { id: entity(40) };
  const tide = narration(101, "The tide has just turned, and the water at the harbor mouth is already running the other way.");
  const piling = narration(102, "Down at the piling, the sensor housing sits directly on the waterline.");
  const chart = narration(103, "The first line shows the water level predicted from the tide table.");
  const photo = narration(104, "An archival photograph shows the same piling before the current sensor was installed.");
  const end = narration(105, "The strange signal did not come from a sudden change in the harbor.");
  const note = narration(201, "Outline: open on the gauge, then the keeper’s log, then the fix.");
  const visual = { type: "visual_only", id: entity(202), orderKey: "row-202", version: 1,
    // Same unresolved saved shape as createResearchClipOccurrenceV2; synthetic
    // snapshot only, deliberately no media reference or frame binding.
    researchClip: { researchProjectId: entity(710002), clipId: entity(710001), clipVersion: 1,
      catalogVideoId: entity(710003), video: { youtubeVideoId: "synthetic", canonicalUrl: "https://youtu.be/synthetic", title: "Ferry wake · wide" },
      loggedSelection: { trackId: entity(710005), transcriptVersion: 1, firstSegmentId: entity(710006),
        lastSegmentId: entity(710007), transcriptStartMs: 1000, transcriptEndMs: 7000, exportStartMs: 1000,
        exportEndMs: 7000, text: "Synthetic clip", timingPrecision: "cue" }, englishText: "Synthetic clip" },
    payload: { kind: "visual", payloadId: entity(20290), pictureKind: "unresolved_visual",
      source: { kind: "unresolved_visual", description: "Research clip lacks verified Timeline media/frame binding" },
      audioPolicy: "mute", framingPolicy: "contain" }, visualOnlyTiming: { kind: "visual_only" } };
  const keeper = narration(203, "The keeper once called the west gauge a nervous instrument, because it answers every passing boat before the harbor itself has moved.");
  const nested = narration(204, "The keeper’s log shows the same spike, written in pencil beside the morning reading.");
  const first = narration(205, "Before the crew left, the keeper wiped the housing with her sleeve and wrote the time beside the reading.");
  const last = narration(206, "The next tide came in without a spike.");
  const page = narration(207, "Every page of the keeper’s notebook begins with the same three entries: the time, the tide, and the state of the housing.");
  const gap = (section, after, before = null) => ({ sectionId: section.id, afterRowId: after?.id ?? null, beforeRowId: before?.id ?? null });
  const bundle = (n, rows, originalGap) => ({ id: entity(n), rows, supportingItems: [], ...(originalGap ? { originalGap } : {}) });
  const outline = (row, kind = "row", parent = null) => ({ rowId: row.id, kind, sectionId: null, parentRowId: parent?.id ?? null });
  return {
    schemaVersion: "script-document/v2", id: documentId, projectId, title: "Harbor Lights Extras fixture",
    activeDraft: { blocks: [signal, tide, piling, evidence, chart, photo, closing, end], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
    stash: [bundle(301, [note]), bundle(302, [visual], gap(signal, tide, piling)), bundle(303, [keeper], gap(signal, piling)),
      bundle(304, [nested], gap(evidence, chart, photo)), bundle(305, [first, last], gap(closing, end)),
      bundle(306, [page], gap(deletedNotebook, photo))],
    stashOutline: [outline(note, "note"), outline(nested, "row", note), outline(visual), outline(keeper), outline(first), outline(last), outline(page)],
    stashGroups: [{ id: entity(401), rowIds: [first.id, last.id] }],
  };
}

// Four ordinary saved items, shared by the isolated empty and few scenarios.
export function fourOrdinaryItems({ few = false } = {}) {
  const document = z68FixtureDocument();
  const note = document.stash[0].rows[0];
  const clip = globalThis.structuredClone(document.stash[1].rows[0]);
  clip.id = entity(800001);
  clip.orderKey = "row-800001";
  clip.payload.payloadId = entity(800002);
  clip.researchClip.clipId = entity(800003);
  clip.researchClip.video.title = "Gulls lift off the breakwater";
  Object.assign(clip.researchClip.loggedSelection, { exportStartMs: 1000, exportEndMs: 10000,
    transcriptStartMs: 1000, transcriptEndMs: 10000 });
  const question = (n, text) => {
    const result = globalThis.structuredClone(note);
    result.id = entity(n);
    result.orderKey = `row-${n}`;
    result.text = text;
    result.tokens = [...text.matchAll(/\S+/gu)].map((match, i) => ({
      id: entity(n + 1 + i), value: match[0], startOffset: match.index,
      endOffset: match.index + match[0].length,
    }));
    result.primaryVisualSequence.id = entity(n + 90);
    result.primaryVisualSequence.slots[0].id = entity(n + 91);
    return result;
  };
  const ask = question(801000, "Ask the harbor authority for the date of the maintenance bulletin.");
  const status = question(802000, "Is the west gauge still on the public status page?");
  status.stashChecklist = { completed: true, manualRevision: 1 };
  if (!few) {
    document.stash = document.stash.slice(0, 1);
    document.stashOutline = document.stashOutline.slice(0, 1);
    document.stashGroups = [];
  }
  const sectionId = entity(803000);
  document.stashSections = [{ id: sectionId, title: "Questions for the harbor authority", rowIds: [] }];
  for (const [index, item, kind, section] of [
    [1, clip, "clip", null], [2, ask, "note", sectionId], [3, status, "note", sectionId],
  ]) {
    document.stash.push({ id: entity(804000 + index), rows: [item], supportingItems: [] });
    document.stashOutline.push({ rowId: item.id, kind, sectionId: section, parentRowId: null });
  }
  return { document, note, clip };
}

// Only the writer-supported returned compact clip carries originalGap. A
// separately captured Research quote cannot carry script-gap provenance today.
export function polishedFewFixture() {
  const { document, clip: ordinaryClip } = fourOrdinaryItems({ few: true });
  const clip = globalThis.structuredClone(ordinaryClip);
  clip.id = entity(806000);
  clip.orderKey = "row-806000";
  clip.payload.payloadId = entity(806001);
  clip.researchClip.clipId = entity(806002);
  clip.researchClip.video.title = "Channel light · wake reaches the piling";
  Object.assign(clip.researchClip.loggedSelection, { exportStartMs: 8000, exportEndMs: 14600,
    transcriptStartMs: 8000, transcriptEndMs: 14600 });
  const [section, , anchor] = document.activeDraft.blocks;
  document.stash.push({ id: entity(806003), rows: [clip], supportingItems: [],
    originalGap: { sectionId: section.id, afterRowId: anchor.id, beforeRowId: null } });
  document.stashOutline.push({ rowId: clip.id, kind: "clip", sectionId: null, parentRowId: null });
  return { document, clip, ordinaryClip };
}

// The enrolled seed page is the existing authorized fixture creation seam.
// Do not navigate or write from the capture page; reject any failed receipt.
export async function provision(page, { baseProjectId } = {}, document) {
  assert.notEqual(document.projectId, baseProjectId);
  const request = async (pathname, method = "GET", body) => {
    const result = await page.evaluate(async ({ pathname, method, body }) => {
      const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, { pathname, method, body });
    assert.ok(result.status >= 200 && result.status < 300, `${method} ${pathname}: ${result.status}`);
    return result.body;
  };
  const created = await request("/authoring/projects", "POST", { projectId: document.projectId, title: document.title,
    clientRequestId: randomUUID(), document });
  const saved = await request(`/authoring/projects/${document.projectId}/document`);
  assert.equal(created.project?.projectId, document.projectId);
  assert.equal(created.duplicateDelivery, false);
  assert.equal(saved.projectId, document.projectId);
  assert.equal(saved.document?.projectId, document.projectId);
  assert.deepEqual(saved.document, document);
  assert.equal(created.documentRevision, 0);
  assert.equal(saved.revision, created.documentRevision);
  assert.match(created.documentDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(saved.digest, created.documentDigest);
  return { projectId: document.projectId, saved, readSaved: () => request(`/authoring/projects/${document.projectId}/document`) };
}

// Distinct stable provisioner identities keep the measurement cache isolated.
export function provisionZ68Fixture(page, options) {
  return provision(page, options, polishedFewFixture().document);
}
export function provisionZ68EmptyFixture(page, options) {
  return provision(page, options, fourOrdinaryItems().document);
}
