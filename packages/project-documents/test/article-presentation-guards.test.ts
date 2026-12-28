import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "vitest";
import type { ArticlePresentationV2, NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { articlePin, articleWordAnchors } from "@vera/contracts/article-presentation";
import { pageSource } from "@vera/contracts/research-clip-client";
import { pinNewPlacement } from "@vera/contracts/page-revision";
import { buildBaseHistory } from "../../contracts/test/page-revision-scenario.js";
import { assertPageWrites, editPage, pageOccurrence, PageAuthoringService, type PageOperation, type PageAuthoringPort } from "../src/page-authoring.js";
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
