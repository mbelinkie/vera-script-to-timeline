import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "vitest";
import type { ArticlePresentationV2, NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2, LocalPageCaptureIdentityV2 } from "@vera/contracts/v2";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2";
import { articlePin, articleWordAnchors } from "@vera/contracts/article-presentation";
import { pageSource } from "@vera/contracts/research-clip-client";
import { pinNewPlacement } from "@vera/contracts/page-revision";
import { buildBaseHistory } from "../../contracts/test/page-revision-scenario.js";
import { assertPageWrites, editPage, pageOccurrence, PageAuthoringService, parseArticleRasterRead, type PageOperation, type PageAuthoringPort } from "../src/page-authoring.js";
import { projectArticlePresentation } from "../src/article-presentation.js";
import type { DocumentView, ProjectDocumentService } from "../src/service.js";

function fixture() {
  const projectId = randomUUID(), payloadId = randomUUID();
  const history = buildBaseHistory(), revision = history.revisions.at(-1)!;
  const payload: NarratedVisualPayloadV2 = {
    kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain", sourceUsage: null,
    source: pageSource(randomUUID(), revision), pagePin: pinNewPlacement(history, { placementId: payloadId }),
    pageFraming: { startPercent: 0, endPercent: 100, target: { kind: "auto" } },
  };
  const row: NarrationBlockV2 = {
    type: "narration", id: randomUUID(), orderKey: "1", version: 1, state: "active", text: "one two",
    tokens: [{ id: randomUUID(), value: "one", startOffset: 0, endOffset: 3 },
      { id: randomUUID(), value: "two", startOffset: 4, endOffset: 7 }],
    notes: [], timingPolicy: "narration_spine", overlayEvents: [],
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), version: 1,
      kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      playoutPolicy: "match_structural_interval", payload }] },
  };
  const digest = "sha256:" + "a".repeat(64);
  const document: ScriptDocumentV2 = {
    schemaVersion: "script-document/v2", id: randomUUID(), projectId, title: "Article",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 1, liveStateVector: "", liveContentHash: digest,
  };
  const words = articleWordAnchors(row, 0, 2);
  const presentation: ArticlePresentationV2 = {
    ...articlePin(payload)!, frames: [{ id: randomUUID(), first: words[0]!, last: words[1]!,
      crop: { x: 0, y: 0, width: 1280 }, outgoing: "ease" }], groups: [],
  };
  const operation: PageOperation = { occurrenceId: payloadId, expectedRevision: 1, expectedDigest: digest,
    clientMutationId: randomUUID(), command: { kind: "article_presentation", presentation } };
  return { projectId, payloadId, row, document, revision, operation, presentation, digest };
}

it("article writes require the dedicated operation and current narration witness", () => {
  const f = fixture();
  const updated = editPage(f.document, f.operation, { current: f.revision });
  assert.deepEqual(pageOccurrence(updated, f.payloadId).payload.articlePresentation, f.presentation);
  assert.throws(() => assertPageWrites(f.document, updated), { metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
  assert.doesNotThrow(() => assertPageWrites(updated, structuredClone(updated)));
  const invalid = structuredClone(f.presentation);
  invalid.frames[0]!.first.quotedWord = "wrong";
  assert.throws(() => editPage(f.document, { ...f.operation, command: { kind: "article_presentation", presentation: invalid } },
    { current: f.revision }), { status: 400 });
  assert.equal(pageOccurrence(f.document, f.payloadId).payload.articlePresentation, undefined);
});

it("article write rejects mismatched exact capture evidence", () => {
  const f = fixture();
  const source = pageOccurrence(f.document, f.payloadId).payload.source;
  if (source.kind !== "research_page_revision") throw new Error("Missing Research Page");
  source.width += 1;
  assert.throws(() => editPage(f.document, f.operation, { current: f.revision }), { status: 409 });
});

it("article projection repeats authorization and exact head check after reading the raster", async () => {
  const f = fixture();
  const head: DocumentView = { projectId: f.projectId, document: f.document, revision: 1, digest: f.digest };
  let after: DocumentView | Error = head, reads = 0;
  const documents = {
    getEditableResearchChoiceDocument: async () => {
      reads++;
      await Promise.resolve();
      const result = reads % 2 === 1 ? head : after;
      if (result instanceof Error) throw result;
      return result;
    },
  } as unknown as ProjectDocumentService;
  const port: PageAuthoringPort = {
    readResearch: () => Promise.resolve(f.revision), latestResearch: () => Promise.resolve(f.revision),
    stageLocal: () => Promise.reject(new Error("Unexpected local write")),
    readResearchPicture: () => Promise.resolve({ revision: f.revision, rasterBase64: "cGljdHVyZQ==" }),
  };
  const service = new PageAuthoringService(documents, port);
  const principal = { principalKind: "user" as const, principalId: randomUUID() };
  const read = () => service.presentation(f.projectId, principal, f.operation);
  assert.equal((await read()).capture.base64, "cGljdHVyZQ==");
  after = { ...head, revision: 2 };
  await assert.rejects(read, { status: 409 });
  const changed = structuredClone(head);
  changed.document.activeDraft.blocks[0]!.version++;
  after = changed;
  await assert.rejects(read, { status: 409 });
  after = new Error("Access revoked");
  await assert.rejects(read, /Access revoked/);
  assert.equal(reads, 8);
});

it("article timeline word, camera and highlight boundaries share the exact rational clock", () => {
  const f = fixture();
  const words = ["The", "jury", "and", "the", "public", "disagreed", "about", "the", "evidence", "today"];
  let offset = 0;
  f.row.text = words.join(" ");
  f.row.tokens = words.map(value => {
    const startOffset = offset;
    offset += value.length + 1;
    return { id: randomUUID(), value, startOffset, endOffset: offset - 1 };
  });
  const payload = pageOccurrence(f.document, f.payloadId).payload;
  const args = { payload, row: f.row, start: 0, end: words.length,
    documentId: f.document.id, projectId: f.projectId, revision: 1, digest: f.digest,
    rowEditRevision: 1, rasterBase64: "cGljdHVyZQ==", researchRevision: f.revision };
  const initial = projectArticlePresentation(args);
  assert.equal(initial.timeline.holds.length, 2);
  const basis = initial.timing.sourceBasis;
  for (const [i, word] of initial.timeline.words.entries()) {
    const hold = basis.holds[i]!;
    assert.equal(word.startSeconds, hold.playerOnset.numerator / hold.playerOnset.denominator);
    assert.equal(word.onsetSeconds, word.startSeconds);
    assert.equal(word.endSeconds, hold.loggedHold.end.numerator / hold.loggedHold.end.denominator);
  }
  assert.equal(initial.timeline.use.endSeconds, initial.timeline.words.at(-1)!.endSeconds);
  for (const [i, frame] of initial.saved.frames.entries()) {
    assert.equal(initial.timeline.holds[i]!.startSeconds, initial.timeline.words[frame.first.ordinal]!.startSeconds);
    assert.equal(initial.timeline.holds[i]!.endSeconds, initial.timeline.words[frame.last.ordinal]!.endSeconds);
  }
  payload.articlePresentation = {
    ...articlePin(payload)!,
    frames: initial.saved.frames.map(frame => ({ ...frame, first: initial.anchors[frame.first.ordinal]!,
      last: initial.anchors[frame.last.ordinal]! })),
    groups: [{ id: randomUUID(), on: initial.anchors[3]!, off: initial.anchors[6]!,
      fadeInSeconds: .3, fadeOutSeconds: .3, boxes: [{ id: randomUUID(), x: 10, y: 10, width: 20, height: 20 }] }],
  };
  const edited = projectArticlePresentation(args);
  assert.equal(edited.resolution.input.groups[0]!.onSeconds, edited.timeline.words[3]!.onsetSeconds);
  assert.equal(edited.resolution.input.groups[0]!.offSeconds, edited.timeline.words[6]!.onsetSeconds);
});

it("an edited article still opens after its words are respelled or removed, and saves again", () => {
  const f = fixture();
  let document = editPage(f.document, f.operation, { current: f.revision });
  const saved = structuredClone(pageOccurrence(document, f.payloadId).payload.articlePresentation);
  const type = (startOffset: number, endOffset: number, insertedText: string) => {
    const result = applyRowEditV2(document, document.rowEditRevision ?? 0, { kind: "edit_narration_text",
      rowId: f.row.id, startOffset, endOffset, insertedText, editId: randomUUID() });
    assert.ok(result.ok, JSON.stringify(result.diagnostics));
    assert.doesNotThrow(() => assertPageWrites(document, result.document));
    document = result.document;
    const { payload, row, start, end } = pageOccurrence(document, f.payloadId);
    assert.deepEqual(payload.articlePresentation, saved);
    return projectArticlePresentation({ payload, row: row!, start: start!, end: end!, documentId: document.id,
      projectId: f.projectId, revision: 2, digest: f.digest, rowEditRevision: document.rowEditRevision ?? 0,
      rasterBase64: "cGljdHVyZQ==", researchRevision: f.revision });
  };
  const respelled = type(0, 3, "won");
  assert.equal(respelled.notice, undefined);
  assert.equal(respelled.saved.frames[0]!.first.text, "won");
  const removed = type(3, 7, "");
  assert.match(removed.notice!, /words this article used were removed/);
  assert.deepEqual(removed.saved.frames.map(frame => [frame.first.text, frame.last.text, frame.crop]),
    [["won", "won", f.presentation.frames[0]!.crop]]);
  const [frame] = removed.saved.frames;
  const presentation: ArticlePresentationV2 = { ...f.presentation,
    frames: [{ ...f.presentation.frames[0]!, first: removed.anchors[frame!.first.ordinal]!, last: removed.anchors[frame!.last.ordinal]! }] };
  document = editPage(document, { ...f.operation, command: { kind: "article_presentation", presentation } }, { current: f.revision });
  assert.deepEqual(pageOccurrence(document, f.payloadId).payload.articlePresentation, presentation);
});

it("a newer capture keeps the article's camera and highlights, unless one falls outside it", () => {
  const f = fixture();
  const { payload } = pageOccurrence(f.document, f.payloadId);
  const local = (height: number) => ({ projectId: f.projectId, captureId: randomUUID(), revisionId: randomUUID(),
    rasterDigest: f.digest, width: 1280, height, status: "ready" }) as unknown as LocalPageCaptureIdentityV2;
  const old = local(4000);
  delete payload.pagePin;
  payload.source = { kind: "capture_revision", captureId: old.captureId, revisionId: old.revisionId, identity: old };
  payload.articlePresentation = { ...f.presentation, ...articlePin(payload)!,
    groups: [{ id: randomUUID(), on: f.presentation.frames[0]!.first, fadeInSeconds: .3, fadeOutSeconds: .3,
      boxes: [{ id: randomUUID(), x: 10, y: 3000, width: 20, height: 20 }] }] };
  const use = (next: LocalPageCaptureIdentityV2) => editPage(f.document, { ...f.operation, command: { kind: "insert_local",
    jobId: randomUUID(), revisionId: next.revisionId, rasterDigest: next.rasterDigest, acknowledgeWarnings: false,
    expectedPreviousSelectionId: null, framing: payload.pageFraming! } }, { local: next });
  const newer = local(3500);
  assert.deepEqual(pageOccurrence(use(newer), f.payloadId).payload.articlePresentation,
    { ...payload.articlePresentation, captureId: newer.captureId, captureVersion: newer.revisionId });
  assert.throws(() => use(local(2900)), { metadata: { operationCode: "ARTICLE_PRESENTATION_OUTSIDE_CAPTURE" } });
});

it("preview reads the exact saved article even when its cues are stale, without edit authorization", async () => {
  const f = fixture();
  const document = editPage(f.document, f.operation, { current: f.revision });
  const payload = pageOccurrence(document, f.payloadId).payload;
  payload.articlePresentation!.frames[0]!.first.tokenId = randomUUID();
  const head: DocumentView = { projectId: f.projectId, document, revision: 1, digest: f.digest };
  const principal = { principalKind: "user" as const, principalId: randomUUID() };
  const before = head;
  let after: DocumentView | Error = head, reads = 0, rasterReads = 0;
  let revision = f.revision;
  const documents = {
    getVerifiedSecondaryTimingBasis: async (projectId: string, actor: typeof principal) => {
      await Promise.resolve();
      assert.equal(projectId, f.projectId);
      assert.deepEqual(actor, principal);
      const result = reads++ % 2 === 0 ? before : after;
      if (result instanceof Error) throw result;
      return result;
    },
  } as unknown as ProjectDocumentService;
  const port: PageAuthoringPort = {
    readResearch: () => Promise.resolve(f.revision), latestResearch: () => Promise.resolve(f.revision),
    stageLocal: () => Promise.reject(new Error("Unexpected local write")),
    readResearchPicture: (actor, source) => {
      rasterReads++;
      assert.deepEqual(actor, principal);
      assert.deepEqual(source, payload.source);
      return Promise.resolve({ revision, rasterBase64: "cGljdHVyZQ==" });
    },
  };
  const service = new PageAuthoringService(documents, port);
  const basis = parseArticleRasterRead({ occurrenceId: f.payloadId, expectedRevision: 1, expectedDigest: f.digest });
  const read = () => service.articleRaster(f.projectId, principal, basis);
  assert.deepEqual(await read(), { pin: articlePin(payload), width: f.revision.capture.width,
    height: f.revision.capture.height, mimeType: "image/png", base64: "cGljdHVyZQ==" });
  after = { ...head, revision: 2 };
  await assert.rejects(read, { status: 409 });
  after = new Error("Access revoked");
  await assert.rejects(read, /Access revoked/);
  const changed = structuredClone(head);
  pageOccurrence(changed.document, f.payloadId).payload.articlePresentation!.frames[0]!.crop.x++;
  after = changed;
  await assert.rejects(read, { status: 409 });
  assert.equal(rasterReads, 4);
  await assert.rejects(() => service.articleRaster(f.projectId, principal, { ...basis, expectedRevision: 2 }), { status: 409 });
  assert.equal(rasterReads, 4);
  assert.throws(() => parseArticleRasterRead({ ...basis, captureId: randomUUID() }));
  // The rejected pre-read basis consumed one read; reset the alternating fixture.
  reads = 0;
  after = head;
  revision = buildBaseHistory().revisions[0]!;
  await assert.rejects(read, { status: 409 });
  assert.equal(rasterReads, 5);
});


it("preview refuses a denied viewer, unsaved intent, and substituted local capture before returning bytes", async () => {
  const f = fixture(), document = editPage(f.document, f.operation, { current: f.revision });
  const payload = pageOccurrence(document, f.payloadId).payload;
  const identity = { projectId: f.projectId, captureId: randomUUID(), revisionId: randomUUID(),
    rasterDigest: f.digest, width: 1280, height: 2160, status: "ready" } as unknown as LocalPageCaptureIdentityV2;
  delete payload.pagePin;
  payload.source = { kind: "capture_revision", captureId: identity.captureId, revisionId: identity.revisionId, identity };
  payload.articlePresentation = { ...f.presentation, ...articlePin(payload)! };
  const head: DocumentView = { projectId: f.projectId, document, revision: 1, digest: f.digest };
  const principal = { principalKind: "user" as const, principalId: randomUUID() };
  let denied = false, reads = 0, returned = identity;
  const documents = { getVerifiedSecondaryTimingBasis: () => denied ? Promise.reject(new Error("Denied before IO")) : Promise.resolve(head) } as unknown as ProjectDocumentService;
  const port: PageAuthoringPort = {
    readResearch: () => Promise.reject(new Error("Unexpected Research read")), latestResearch: () => Promise.reject(new Error("Unexpected Research read")),
    stageLocal: () => Promise.reject(new Error("Unexpected local write")),
    readLocal: (actor, reference, pin) => {
      reads++;
      assert.deepEqual(actor, principal);
      assert.deepEqual(reference, { projectId: f.projectId, kind: "draft_occurrence", resourceId: document.id,
        resourceVersionDigest: document.liveContentHash, occurrenceId: f.payloadId });
      assert.deepEqual(pin, identity);
      return Promise.resolve({ identity: returned, rasterBase64: "cGljdHVyZQ==" });
    },
  };
  const service = new PageAuthoringService(documents, port);
  const basis = { occurrenceId: f.payloadId, expectedRevision: 1, expectedDigest: f.digest };
  const read = () => service.articleRaster(f.projectId, principal, basis);
  assert.deepEqual(await read(), { pin: articlePin(payload), width: identity.width, height: identity.height,
    mimeType: "image/png", base64: "cGljdHVyZQ==" });
  denied = true;
  await assert.rejects(read, /Denied before IO/);
  assert.equal(reads, 1);
  denied = false;
  returned = { ...identity, revisionId: randomUUID() };
  await assert.rejects(read, { status: 409 });
  assert.equal(reads, 2);
  delete payload.articlePresentation;
  await assert.rejects(read, { status: 409 });
  assert.equal(reads, 2);
  await assert.rejects(() => service.articleRaster(f.projectId, principal, { ...basis, occurrenceId: randomUUID() }));
  assert.equal(reads, 2);
});
