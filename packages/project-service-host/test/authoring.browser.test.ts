import { transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { captureFixture } from "./youtube-presentation-capture-fixture.js";
import { pins as presentationPins } from "./youtube-presentation-fixture.js";
import { execFile as execFileCallback } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { appendFile, chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { promisify } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { applyRowEditV2, createResearchClipOccurrenceV2, evaluateYouTubePresentation, projectPrimarySequenceV2, snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import { matchingResearchCutTranscript, ResearchReadError, type ResearchAudioChoice, type ResearchAudioRole } from "@vera/contracts/research-clip-client";
import { resolveMediaRequirementsV2, sourceDurationV2 } from "@vera/contracts/compiler-core-v2";
import type { SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import { compileTimelineV2 } from "@vera/contracts/compiler-core-v2";
import { exportPrompter } from "@vera/contracts/prompter-export";
import { boundPrimaryFixture, researchCandidate, researchId, researchNestedNote, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import type { CompilerDependenciesV2, ResearchMusicSelectionV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, type SqlClient } from "@vera/project-authorization";
import { applyProjectBuildsMigration } from "@vera/project-builds";
import {
  applyProjectCommentsMigration,
  applyProjectDocumentsMigration,
  applyProjectHistoryMigration,
  applyProjectIdeasMigration,
  applyProjectSubtitleCopiesMigration, applyProjectDictionaryMigration, applyProjectPresenterRecordingsMigration,
} from "@vera/project-documents";
import { applyProjectCollaborationMigration } from "@vera/project-collaboration";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { QaConfig } from "../src/qa-config.js";
import type { QaPgPool } from "../src/pg-pool.js";
import { startQaServer, type QaHostInfrastructure, type QaRunningServer } from "../src/serve.js";
import { unusedLoopbackPort } from "./loopback-port.js";
import { withClashingPassage } from "./prompter-collision-fixture.js";
import { prepareTransitionFixture, transitionEvidenceFixture } from "./transition-evidence-fixture.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import type { CaptureRaster, PresentationPins, YouTubePresentationProjection } from "../src/youtube-presentation-projection.js";
import { makeResearchBindingProofMedia, writeLoggedClipAudioWorker } from "./research-binding-proof-media.js";
import { pasteParagraphBlocks } from "../browser/narration-editor.js";

const execFile = promisify(execFileCallback);
const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DOCUMENT_FIXTURE = new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json",
  import.meta.url,
);
const VISUAL_ONLY_FIXTURE = new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-image-still-25fps-default.input.golden.json",
  import.meta.url,
);
const CAPTURE_FIXTURE = new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-capture-still-25fps-default.input.golden.json",
  import.meta.url,
);
const GRAPHIC_FIXTURE = new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-graphic-still-25fps-default.input.golden.json",
  import.meta.url,
);
const RETURN_FIXTURE = new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json",
  import.meta.url,
);

interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

interface SavedDocument {
  readonly document: ScriptDocumentV2;
  readonly revision: number;
  readonly digest: string;
}

interface BrowserVisualTestApi {
  queueVisualCommand(intent: unknown, label: string): Promise<boolean>;
  queueCommand(intent: unknown, label: string, options: { structural: boolean }): Promise<boolean>;
  queueResearchClipInsert(request: { researchProjectId: string; clipId: string; clipVersion: number;
    placement: unknown }): Promise<boolean>;
  queueResearchStillInsert(request: { researchProjectId: string; itemId: string; itemVersion: number;
    placement: unknown }): Promise<boolean>;
  researchCatalogGet(researchProjectId?: string, clipId?: string): Promise<unknown>;
  researchTrimBasis(): unknown;
  queueResearchTrim(basis: unknown, command: unknown): Promise<boolean>;
  openScript(projectId: string): Promise<void>;
  researchStillCatalogGet(researchProjectId: string, offset?: number): Promise<unknown>;
  projectedPrimaryRow(rowId: string): { brackets: Array<{ endTokenIndexExclusive: number }>; cards?: Array<{
    kind: string; startTokenIndex?: number; endTokenIndexExclusive?: number; slotId?: string;
  }> } | null;
  renderEditor(): void;
  invalidateProjection(): void;
}

declare global {
  interface Window { __veraVisualTest?: BrowserVisualTestApi }
}

// Browser app.js is a real ESM script. Expose its existing exports only in
// tests; Vitest otherwise rewrites import() inside page.evaluate into a
// server-side loader that does not exist in Chromium.
async function exposeVisualTestApi(page: Page): Promise<void> {
  await page.route("**/app.js", async (route) => {
    // A fresh connection each time: a kept-alive one can be closed by the host's 3 s idle limit
    // just as it is reused, which failed this fetch with ECONNRESET and hung the page load.
    const response = await route.fetch({ headers: { ...route.request().headers(), connection: "close" } });
    await route.fulfill({ response, body: `${await response.text()}\nwindow.__veraVisualTest = { queueCommand, queueVisualCommand, queueResearchClipInsert, queueResearchStillInsert, researchCatalogGet, researchStillCatalogGet, researchTrimBasis, queueResearchTrim, openScript, projectedPrimaryRow, renderEditor, invalidateProjection };` });
  });
}

/* The host speaks PostgreSQL through this pool port; serialize PGlite's single session. */
function pglitePool(database: PGlite): QaPgPool {
  let previous = Promise.resolve();
  return {
    connect: async () => {
      const waiting = previous;
      let unlock: () => void = () => undefined;
      previous = new Promise<void>((resolve) => { unlock = resolve; });
      await waiting;
      let released = false;
      const client: SqlClient = {
        query: async <R>(sql: string, parameters?: readonly unknown[]) => {
          const result = await database.query<R>(sql, parameters ? [...parameters] : []);
          return { rows: result.rows };
        },
        exec: async (sql: string) => await database.exec(sql),
        release: () => {
          if (released) return;
          released = true;
          unlock();
        },
      };
      return client;
    },
    close: async () => await database.close(),
  };
}

/* Use the production SQL migrations while omitting only Postgres role/database identity checks. */
const migratePGlite: NonNullable<QaHostInfrastructure["migrate"]> = async (pool) => {
  const db = await pool.connect();
  try {
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    await applyProjectIdeasMigration(db);
    await applyProjectSubtitleCopiesMigration(db);
    await applyProjectPresenterRecordingsMigration(db);
    await applyProjectDictionaryMigration(db);
    await applyProjectBuildsMigration(db);
    await applyProjectCollaborationMigration(db);
    return [];
  } finally {
    db.release?.();
  }
};

function documentFixture(projectId: string): { document: ScriptDocumentV2; firstRowText: string } {
  const source = JSON.parse(readFileSync(DOCUMENT_FIXTURE, "utf8")) as {
    document: ScriptDocumentV2;
  };
  const document = structuredClone(source.document);
  document.id = randomUUID();
  document.projectId = projectId;
  document.title = "Browser saved script";
  const narration = document.activeDraft.blocks.find((block) => block.type === "narration");
  if (!narration) throw new Error("browser document fixture has no narration row");
  const visualSource = JSON.parse(readFileSync(VISUAL_ONLY_FIXTURE, "utf8")) as { document: ScriptDocumentV2 };
  const row = visualSource.document.activeDraft.blocks.find((block) => block.type === "visual_only");
  if (!row) throw new Error("browser visual fixture has no visual-only row");
  document.activeDraft.blocks.push({
    ...row, id: randomUUID(), orderKey: "z", payload: { ...row.payload, payloadId: randomUUID() },
    additionalVisuals: [{
      payload: { ...row.payload, payloadId: randomUUID(), pictureKind: "clip" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 25 } },
    }],
  });
  return { document, firstRowText: narration.text };
}

function narrationWords(text: string): Array<{ id: string; value: string; startOffset: number; endOffset: number }> {
  return [...text.matchAll(/[^\s[\]]+/gu)].map((match) => ({
    id: randomUUID(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
  }));
}

/** Valid, saved v2 narration: the expected bytes come from #37, not UI text assembly. */
function prompterBrowserFixture(document: ScriptDocumentV2): ScriptDocumentV2 {
  const result = structuredClone(document);
  const rowId = randomUUID();
  const text = "Spoken words. Another sentence!";
  result.activeDraft.blocks = [{
    type: "section", id: randomUUID(), title: "Act One", orderKey: "0", version: 1,
  }, {
    type: "narration", id: rowId, orderKey: "1", text, tokens: narrationWords(text),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  }, {
    type: "direction", id: randomUUID(), orderKey: "2", text: "NEVER SPEAK THIS DIRECTION",
    buildBehavior: "none", version: 1,
  }];
  const savedId = randomUUID();
  result.stash = [{ id: randomUUID(), rows: [{
    type: "note_draft", id: savedId, orderKey: "parked", text: "STASH PRIVATE",
    state: "excluded", version: 1,
  }], supportingItems: [] }];
  result.stashOutline = [{ rowId: savedId, kind: "row", parentRowId: null, sectionId: null }];
  return result;
}

function editableDocumentFixture(
  projectId: string,
  text: string,
  withSecondVisual = false,
): { document: ScriptDocumentV2; firstRowText: string; rowId: string; anchorTokenId?: string } {
  const seeded = documentFixture(projectId);
  const row = seeded.document.activeDraft.blocks.find((block) => block.type === "narration");
  if (!row || row.type !== "narration") throw new Error("browser document fixture has no narration row");
  const tokens = narrationWords(text);
  row.text = text;
  row.tokens = tokens;

  let anchorTokenId: string | undefined;
  if (withSecondVisual) {
    const sequence = row.primaryVisualSequence;
    const firstSlot = sequence?.slots[0];
    const anchorToken = tokens[4];
    if (!sequence || !firstSlot || firstSlot.kind !== "content" || firstSlot.payload.kind !== "visual" || !anchorToken) {
      throw new Error("browser narration fixture cannot add its repeated-word visual");
    }
    anchorTokenId = anchorToken.id;
    sequence.slots = [firstSlot, {
      ...firstSlot,
      id: randomUUID(),
      relation: { kind: "sequential" },
      boundaryBefore: {
        kind: "spoken_word",
        anchor: {
          blockId: row.id, tokenId: anchorToken.id, affinity: "before",
          quotedWord: anchorToken.value, anchorVersion: 1,
        },
      },
      payload: { ...firstSlot.payload, payloadId: randomUUID() },
    }];
  }
  return { document: seeded.document, firstRowText: text, rowId: row.id, ...(anchorTokenId ? { anchorTokenId } : {}) };
}

/** Model-shaped r29 examples; the page must render the model's projection, not the stored slot list. */
function onCameraDocumentFixture(projectId: string, arrangement: "after-still" | "return" | "different-shot") {
  const seeded = editableDocumentFixture(projectId, "one two three four five six seven eight nine");
  const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
  if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing narration sequence");
  const original = row.primaryVisualSequence.slots[0];
  if (!original || original.kind !== "content") throw new Error("missing base visual");
  const anchor = (index: number) => ({
    kind: "spoken_word" as const,
    anchor: {
      blockId: row.id, tokenId: row.tokens[index]!.id, affinity: "before" as const,
      quotedWord: row.tokens[index]!.value, anchorVersion: 1,
    },
  });
  const camera = (index: number, framing?: "wide" | "tight") => ({
    ...original, id: randomUUID(), relation: { kind: "sequential" as const },
    boundaryBefore: anchor(index),
    payload: { kind: "on_camera" as const, presenterChoiceId: null, ...(framing ? { framing } : {}) },
  });
  const still = { ...original, relation: { kind: "sequential" as const }, boundaryBefore: anchor(3) };
  if (arrangement === "after-still") {
    const after = camera(3);
    row.primaryVisualSequence.slots = [original, after];
    return { ...seeded, firstCameraSlotId: after.id };
  }
  const first = { ...camera(3), relation: { kind: "base" as const }, boundaryBefore: { kind: "row_start" as const } };
  const last = camera(6, arrangement === "different-shot" ? "tight" : undefined);
  row.primaryVisualSequence.slots = [first, still, last];
  return { ...seeded, firstCameraSlotId: first.id, lastCameraSlotId: last.id };
}

function foldedLetterRangeFixture(projectId: string, text =
  "A folded letter sat inside the sleeve for months. I think this was meant for whoever came next. The archivist placed a blank card beside it.") {
  const seeded = editableDocumentFixture(projectId, text);
  const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
  if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing narration sequence");
  const first = row.primaryVisualSequence.slots[0];
  if (first?.kind !== "content" || first.payload.kind !== "visual") throw new Error("missing first still");
  const anchor = (index: number) => ({
    kind: "spoken_word" as const,
    anchor: { blockId: row.id, tokenId: row.tokens[index]!.id, affinity: "before" as const,
      quotedWord: row.tokens[index]!.value, anchorVersion: 1 },
  });
  const oc = { ...first, id: randomUUID(), relation: { kind: "sequential" as const },
    boundaryBefore: anchor(9), payload: { kind: "on_camera" as const, presenterChoiceId: null, framing: "tight" as const } };
  const second = { ...first, id: randomUUID(), relation: { kind: "sequential" as const },
    boundaryBefore: anchor(18), payload: { ...first.payload, payloadId: randomUUID() } };
  row.primaryVisualSequence.slots = [first, oc, second];
  return { ...seeded, firstSlotId: first.id, cameraSlotId: oc.id, secondSlotId: second.id };
}

function multiNarrationDocumentFixture(
  projectId: string,
  texts: readonly string[],
): { document: ScriptDocumentV2; rowIds: string[] } {
  if (texts.length < 2) throw new Error("browser row fixture needs at least two narration rows");
  const seeded = documentFixture(projectId);
  const first = seeded.document.activeDraft.blocks.find((block) => block.type === "narration");
  if (!first || first.type !== "narration") throw new Error("browser document fixture has no narration row");
  first.text = texts[0]!;
  first.tokens = narrationWords(first.text);
  const rows = [first];
  for (const text of texts.slice(1)) {
    const row = structuredClone(first);
    row.id = randomUUID();
    row.orderKey = `row-${row.id}`;
    row.text = text;
    row.tokens = narrationWords(text);
    if (row.primaryVisualSequence) {
      row.primaryVisualSequence.id = randomUUID();
      row.primaryVisualSequence.slots = row.primaryVisualSequence.slots.map((slot) => {
        if (slot.kind !== "content") return { ...slot, id: randomUUID() };
        const payload = slot.payload.kind === "visual" && slot.payload.source.kind === "media_reference"
          ? { ...slot.payload, payloadId: randomUUID(), source: { ...slot.payload.source, mediaReferenceId: randomUUID() } }
          : { ...slot.payload, payloadId: randomUUID() };
        return {
          ...slot,
          id: randomUUID(),
          relation: { kind: "base" },
          boundaryBefore: { kind: "row_start" },
          payload,
        };
      });
    }
    rows.push(row);
  }
  const visualOnlyIndex = seeded.document.activeDraft.blocks.findIndex((block) => block.type === "visual_only");
  seeded.document.activeDraft.blocks.splice(visualOnlyIndex < 0 ? seeded.document.activeDraft.blocks.length : visualOnlyIndex, 0, ...rows.slice(1));
  return { document: seeded.document, rowIds: rows.map((row) => row.id) };
}

function draggableVisualFixture(projectId: string) {
  const seeded = multiNarrationDocumentFixture(projectId, [
    "one two three four five six seven eight nine ten",
    "footage leaves this row for another passage",
  ]);
  const target = seeded.document.activeDraft.blocks.find((row) => row.id === seeded.rowIds[0]);
  const source = seeded.document.activeDraft.blocks.find((row) => row.id === seeded.rowIds[1]);
  if (target?.type !== "narration" || source?.type !== "narration") throw new Error("missing drag rows");
  const first = target.primaryVisualSequence!.slots[0];
  const moved = source.primaryVisualSequence!.slots[0];
  if (first?.kind !== "content" || first.payload.kind !== "visual" ||
      moved?.kind !== "content" || moved.payload.kind !== "visual") throw new Error("missing pictured slots");
  target.primaryVisualSequence!.slots.push({ ...structuredClone(first), id: randomUUID(),
    payload: { ...first.payload, payloadId: randomUUID() }, relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: {
      blockId: target.id, tokenId: target.tokens[5]!.id, affinity: "before",
      quotedWord: target.tokens[5]!.value, anchorVersion: 1,
    } },
  });
  // The footage has a real in/out point. Moving it must not reset the trim.
  moved.payload.selectedSourceRange = {
    startFrame: moved.payload.sourceUsage?.sourceInFrame ?? 0, durationFrames: 25,
  };
  return { ...seeded, targetId: target.id, sourceId: source.id,
    movedSlotId: moved.id, movedPayload: structuredClone(moved.payload),
    targetTokenRange: { start: target.tokens[3]!.startOffset, end: target.tokens[6]!.endOffset } };
}

async function appRequest(
  page: Page,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<ApiResult> {
  return await page.evaluate(async ({ requestPath, requestMethod, requestBody }) => {
    const response = await fetch(requestPath, {
      method: requestMethod,
      headers: {
        "X-VERA-Authoring": "1",
        "X-VERA-Session": localStorage.getItem("vera.authoring.sessionProof") ?? "",
        ...(requestBody === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
    });
    return { status: response.status, body: await response.json() as unknown };
  }, { requestPath: path, requestMethod: method, requestBody: body });
}

async function createProject(page: Page, origin: string, title: string): Promise<string> {
  await page.goto(origin + "/classic");
  await page.locator("#new-project-title").fill(title);
  await page.locator("#new-project-form button[type=submit]").click();
  await page.locator("#script-rows").waitFor({ state: "visible" });
  const id = new URL(page.url()).searchParams.get("project");
  if (!id) throw new Error("new project did not open a project URL");
  return id;
}

async function saveDocumentFixture(page: Page, projectId: string, document: ScriptDocumentV2): Promise<void> {
  const initial = await appRequest(page, `/authoring/projects/${projectId}/document`);
  expect(initial.status).toBe(200);
  const saved = initial.body as SavedDocument;
  document.id = saved.document.id;
  document.projectId = projectId;
  const response = await appRequest(page, `/authoring/projects/${projectId}/document`, "PUT", {
    expectedRevision: saved.revision,
    clientMutationId: randomUUID(),
    document,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

async function narrationRowFromApi(page: Page, projectId: string, rowId: string): Promise<Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }> | null> {
  const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
  if (response.status !== 200) return null;
  const document = (response.body as SavedDocument).document;
  const row = document.activeDraft.blocks.find((block) => block.id === rowId);
  return row?.type === "narration" ? row : null;
}

async function narrationRowsFromApi(page: Page, projectId: string): Promise<Array<Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }>>> {
  const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
  if (response.status !== 200) return [];
  return (response.body as SavedDocument).document.activeDraft.blocks.filter(
    (block): block is Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }> => block.type === "narration",
  );
}

async function waitForNarrationText(page: Page, projectId: string, rowId: string, text: string): Promise<void> {
  await expect.poll(async () => (await narrationRowFromApi(page, projectId, rowId))?.text ?? null).toBe(text);
}

async function waitForNarrationCount(page: Page, projectId: string, count: number): Promise<void> {
  await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(count);
}

async function editorText(editor: Locator): Promise<string> {
  return await editor.evaluate((element) =>
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent ?? "");
}

async function placeCaret(editor: Locator, offset: number): Promise<void> {
  await editor.focus();
  await editor.evaluate((element, wanted) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    let remaining = wanted;
    while (node && remaining > (node.textContent?.length ?? 0)) {
      remaining -= node.textContent?.length ?? 0;
      node = walker.nextNode();
    }
    const range = element.ownerDocument.createRange();
    if (node) range.setStart(node, Math.min(remaining, node.textContent?.length ?? 0));
    else {
      range.selectNodeContents(element);
      range.collapse(false);
    }
    range.collapse(true);
    const selection = element.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, offset);
}

async function selectText(editor: Locator, from: number, to: number): Promise<void> {
  await editor.focus();
  await editor.evaluate((element, { from, to }) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node as Text);
    const point = (offset: number): [Node, number] => {
      let left = offset;
      for (const current of nodes) {
        if (left <= current.length) return [current, left];
        left -= current.length;
      }
      return [nodes.at(-1) ?? element, nodes.length ? nodes.at(-1)!.length : 0];
    };
    const selection = element.ownerDocument.getSelection();
    const range = element.ownerDocument.createRange();
    const [startNode, startOffset] = point(from);
    const [endNode, endOffset] = point(to);
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, { from, to });
}

async function textCharacterPosition(editor: Locator, offset: number): Promise<{ x: number; y: number }> {
  return await editor.evaluate((element, start) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    let cursor = 0;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue ?? "";
      if (start < cursor + text.length) {
        const local = start - cursor;
        const range = element.ownerDocument.createRange();
        range.setStart(node, local);
        range.setEnd(node, Math.min(local + 1, text.length));
        const character = range.getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return { x: character.left - bounds.left + character.width / 2,
          y: character.top - bounds.top + character.height / 2 };
      }
      cursor += text.length;
    }
    throw new Error("Requested narration character is no longer available");
  }, offset);
}

async function dispatchPlainPaste(editor: Locator, text: string): Promise<void> {
  await editor.evaluate((element, plain) => {
    const data = new DataTransfer();
    data.setData("text/plain", plain);
    data.setData("text/html", `<strong>Ignored formatted ${plain.length}</strong>`);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    element.dispatchEvent(event);
    if (!event.defaultPrevented) throw new Error("Plain-text paste escaped the editor");
  }, text);
}

describe("pure plain clipboard grouping", () => {
  it.each([
    ["a", ["a"]], ["a\nb", ["a\nb"]], ["a\nb\n\nc", ["a\nb", "c"]],
    ["a\r\nb\r\n\r\nc", ["a\nb", "c"]], ["a\n", ["a\n"]],
    ["a\n\n", ["a", ""]], ["\n\nb", ["", "b"]],
    ["a\n\n\nb", ["a", "b"]], ["", [""]],
  ])("preserves paragraph and row boundaries in %j", (source, expected) => {
    expect(pasteParagraphBlocks(source)).toEqual(expected);
  });
});

async function setSlider(page: Page, selector: string, value: number): Promise<void> {
  await page.locator(selector).evaluate((element, nextValue) => {
    const input = element as HTMLInputElement;
    input.value = String(nextValue);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

describe("browser authoring over the local project service", () => {
  const loggedClip = researchCandidate();
  const browserStillBytes = Buffer.from("UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAAAcQBSxg/wMR0f8A", "base64");
  const browserStillHash = createHash("sha256").update(browserStillBytes).digest("hex");
  const loggedStill = {
    researchProjectId: loggedClip.projectId,
    itemId: randomUUID(), itemVersion: 3, sourceId: randomUUID(),
    title: "Saved browser still", credit: "Synthetic still credit",
    licence: "Synthetic permission", usageNote: "Synthetic retained fixture",
    provenance: {
      kind: "url" as const, sourceUrl: "https://offline.example.invalid/still.webp",
      pageUrl: "https://offline.example.invalid/article", inputSha256: browserStillHash,
    },
    original: {
      versionId: "browser-still-original-v3", sha256: browserStillHash,
      byteCount: browserStillBytes.length, mimeType: "image/webp" as const, width: 1, height: 1,
    },
  };
  const quoteText = "A quiet clue surfaced.";
  const quoteDisplayText = "A quiet clue surfaced.";
  const quoteCitationText = 'Vale, Mara. "A quiet clue surfaced." The Harbor Ledger, 25 Nov. 2026.';
  const loggedQuote = {
    itemId: randomUUID(), researchProjectId: loggedClip.projectId, sourceId: randomUUID(), itemVersion: 3,
    text: quoteText, displayText: quoteDisplayText, speakerName: "Mara Vale", speakerTitle: "Reporter",
    sourceTitle: "The Harbor Ledger", citationText: quoteCitationText,
    italicSpan: { start: quoteCitationText.indexOf("The Harbor Ledger"), end: quoteCitationText.indexOf("The Harbor Ledger") + "The Harbor Ledger".length },
    createdAt: "2026-11-25T16:00:00.000Z", logger: randomUUID(), topics: ["Harbor"], credit: "Synthetic quote credit",
    sourceKind: "web_page" as const,
  };
  const typedQuoteWithPicture = {
    ...loggedQuote, itemId: randomUUID(), sourceId: randomUUID(), text: "The typed harbor note is ready.",
    displayText: "The typed harbor note is ready.", speakerName: "Matthew Vale", speakerTitle: "Witness",
    sourceTitle: "Field notes", sourceKind: "offline" as const,
  };
  const typedQuoteWithoutPicture = {
    ...loggedQuote, itemId: randomUUID(), sourceId: randomUUID(), text: "The typed clue has no picture.",
    displayText: "The typed clue has no picture.", speakerName: "Jules Vale", speakerTitle: "Witness",
    sourceTitle: "Unpictured notes", sourceKind: "offline" as const,
  };
  const loggedQuotes = [loggedQuote, typedQuoteWithPicture, typedQuoteWithoutPicture];
  const picturePin = (quote: typeof loggedQuote | typeof typedQuoteWithPicture) => ({
    researchProjectId: quote.researchProjectId,
    ownerKind: quote === loggedQuote ? "web_capture" as const : "quote" as const,
    ownerId: quote === loggedQuote ? randomUUID() : quote.itemId,
    revisionId: randomUUID(),
    original: { versionId: "browser-quote-original-v3", sha256: browserStillHash,
      byteCount: browserStillBytes.length, mimeType: "image/webp" as const, width: 1, height: 1 },
  });
  const quotePictures = new Map<string, ReturnType<typeof picturePin>>([
    [loggedQuote.itemId, picturePin(loggedQuote)],
    [typedQuoteWithPicture.itemId, picturePin(typedQuoteWithPicture)],
  ]);
  let observedRetainedPins: unknown[] | undefined;
  const audioPin = {
    researchProjectId: loggedClip.projectId, sourceId: randomUUID(), itemVersion: 3,
    startMs: 100, endMs: 2450,
  };
  const audioCandidate = (title: string, role: ResearchAudioRole): ResearchAudioChoice => ({
    status: "candidate", selection: { ...audioPin, itemId: randomUUID(), title, role,
      sourceVersion: 2, playbackHash: "sha256:" + "1".repeat(64),
      ...(role === "speech" ? { speechExcerpt: "The saved harbor interview" } : {}) },
  });
  const audioFixtures: ResearchAudioChoice[] = [
    audioCandidate("Named interview", "speech"), audioCandidate("Quiet harbor", "ambience"),
    audioCandidate("Door closing", "sound_effect"), audioCandidate("Theme music", "music"),
    { status: "relink_required", selection: { ...audioPin, itemId: randomUUID(), title: "Local original", role: "music" } },
    { status: "unavailable", selection: { ...audioPin, itemId: randomUUID(), title: "Missing original", role: "speech" } },
    { status: "unassigned", selection: { ...audioPin, itemId: randomUUID(), title: "Unsorted audio", sourceVersion: 2 } },
  ];
  let audioEnabled = false;
  let audioStale = false;
  let audioPlacementWav: Buffer<ArrayBuffer> | undefined;
  const audioOffsets: number[] = [];
  let researchVisible = true;
  let researchProjects = [{ id: loggedClip.projectId, name: "Browser test catalog" }];
  let researchClips = [loggedClip];
  let researchMedia: ResearchMediaConfig | undefined;
  let musicFixture: { selection: ResearchMusicSelectionV2; wav: Buffer<ArrayBuffer>; stale: boolean } | undefined;
  let transcriptWorkspace: unknown;
  let presentationFixture: { projectId: string; rowId: string; payloadId: string; pins: PresentationPins; raster: CaptureRaster } | undefined;
  let directory: string;
  let databaseDirectory: string;
  let browser: Browser;
  let context: BrowserContext;
  let database: PGlite;
  let host: QaRunningServer | undefined;
  let config: QaConfig;
  let authoringToken: string;
  const quoteTemplateChoices = new Map<string, SelectableQuoteTemplate[]>();

  async function startHost(): Promise<void> {
    database = new PGlite({ dataDir: databaseDirectory });
    await database.waitReady;
    const pool = pglitePool(database);
    host = await startQaServer(config, { createPool: () => pool, migrate: migratePGlite,
      quoteTemplates: { listSelectableQuoteTemplates: (_actor, projectId) => ({ ok: true, value: quoteTemplateChoices.get(projectId) ?? [] }) },
      ...(researchMedia ? { researchMedia } : {}),
      youtubePresentationSelection: (doc, rowId, payloadId) => {
        const fixture = presentationFixture;
        return Promise.resolve(fixture && researchVisible && fixture.projectId === doc.projectId &&
          fixture.rowId === rowId && fixture.payloadId === payloadId ? fixture.pins : undefined);
      },
      youtubePresentationCapture: (doc, rowId, payloadId, pin) => {
        const fixture = presentationFixture;
        return Promise.resolve(fixture && researchVisible && fixture.projectId === doc.projectId &&
          fixture.rowId === rowId && fixture.payloadId === payloadId &&
          pin.captureId === fixture.raster.pin.captureId && pin.revisionId === fixture.raster.pin.revisionId &&
          pin.rasterDigest === fixture.raster.pin.rasterDigest ? fixture.raster : undefined);
      },
      researchCatalog: {
        projects: () => Promise.resolve(researchVisible ? researchProjects : []),
        clips: (projectId) => Promise.resolve(researchVisible ? researchClips.filter((clip) =>
          clip.projectId.toLowerCase() === projectId.toLowerCase()) : []),
        clip: (projectId, clipId) => {
          const clip = researchClips.find((candidate) => candidate.projectId.toLowerCase() === projectId.toLowerCase() &&
            candidate.id.toLowerCase() === clipId.toLowerCase());
          if (!researchVisible || !clip) {
            return Promise.reject(new ResearchReadError(403, "The Research clip is no longer accessible."));
          }
          return Promise.resolve(structuredClone(clip));
        },
        musicSelections: (projectId, offset) => {
          const fixture = musicFixture;
          if (!fixture || projectId !== fixture.selection.researchProjectId) return Promise.resolve({ music: [], nextOffset: null });
          if (offset === 0) return Promise.resolve({ music: [], nextOffset: 1 });
          const { researchProjectId, sourceId, itemVersion, startMs, endMs } = fixture.selection;
          const base = { researchProjectId, sourceId, itemVersion, startMs, endMs };
          return Promise.resolve({ music: [
            { status: "candidate" as const, selection: structuredClone(fixture.selection) },
            { status: "relink_required" as const, selection: { ...base, itemId: researchId(711091), title: "File preview" } },
          ], nextOffset: null });
        },
        musicSelection: (projectId, itemId) => {
          const fixture = musicFixture;
          if (!fixture || projectId !== fixture.selection.researchProjectId || itemId !== fixture.selection.itemId) {
            return Promise.reject(new ResearchReadError(404, "Music unavailable."));
          }
          const selection = structuredClone(fixture.selection);
          if (fixture.stale) selection.itemVersion++;
          return Promise.resolve({ status: "candidate" as const, selection, mimeType: "audio/wav", playbackHash: selection.playbackHash });
        },
        musicPlayback: () => {
          if (audioPlacementWav) return Promise.resolve(audioPlacementWav);
          if (!musicFixture) return Promise.reject(new ResearchReadError(404, "Music unavailable."));
          return Promise.resolve(musicFixture.wav);
        },
        audioSelections: (projectId, offset) => {
          const fixture = musicFixture;
          if (fixture && projectId === fixture.selection.researchProjectId) {
            if (offset === 0) return Promise.resolve({ audio: [], nextOffset: 1 });
            const { researchProjectId, sourceId, itemVersion, startMs, endMs } = fixture.selection;
            const audio: ResearchAudioChoice[] = [
              { status: "candidate", selection: { ...fixture.selection, role: "music" } },
              { status: "relink_required", selection: { researchProjectId, sourceId, itemVersion, startMs, endMs,
                itemId: researchId(711091), title: "File preview" } },
              ...audioFixtures,
            ];
            return Promise.resolve({ audio, nextOffset: null });
          }
          if (!audioEnabled || projectId !== loggedClip.projectId) return Promise.resolve({ audio: [], nextOffset: null });
          audioOffsets.push(offset);
          return Promise.resolve(offset === 0 ? { audio: [], nextOffset: 12 } :
            { audio: structuredClone(audioFixtures), nextOffset: null });
        },
        audioSelection: (projectId, itemId, expectedVersion, options) => {
          const choice = audioFixtures.find(({ selection }) => selection.researchProjectId === projectId &&
            selection.itemId === itemId && selection.itemVersion === expectedVersion);
          if (audioStale || !choice) return Promise.reject(new ResearchReadError(409, "Saved audio changed."));
          const verifiedHash = options?.verifyUnassignedPlayback && audioPlacementWav
            ? "sha256:" + createHash("sha256").update(audioPlacementWav).digest("hex") : undefined;
          if (choice.status === "unassigned" && verifiedHash) {
            return Promise.resolve({ ...choice, selection: { ...choice.selection, playbackHash: verifiedHash } });
          }
          // Named candidates verify the same way on the edit path.
          if (choice.status === "candidate" && verifiedHash) {
            return Promise.resolve({ ...choice, selection: { ...choice.selection, playbackHash: verifiedHash } });
          }
          return Promise.resolve(structuredClone(choice));
        },
        audioPreparationSelection: (projectId, itemId, expectedVersion) => {
          const fixture = musicFixture;
          if (fixture && projectId === fixture.selection.researchProjectId && itemId === fixture.selection.itemId) {
            if (fixture.stale || expectedVersion !== fixture.selection.itemVersion) {
              return Promise.reject(new ResearchReadError(409, "The saved audio selection changed."));
            }
            return Promise.resolve({ role: "music" as const, mimeType: "audio/wav", selection: structuredClone(fixture.selection) });
          }
          const choice = audioFixtures.find(({ selection }) => selection.researchProjectId === projectId &&
            selection.itemId === itemId && selection.itemVersion === expectedVersion);
          const wav = audioPlacementWav ?? fixture?.wav;
          if (audioStale || !choice || !wav ||
              !["candidate", "unassigned"].includes(choice.status)) {
            return Promise.reject(new ResearchReadError(409, "Saved audio changed."));
          }
          const { researchProjectId, sourceId, itemVersion, title, startMs, endMs, role } = choice.selection;
          return Promise.resolve({ role, mimeType: "audio/wav", selection: {
            researchProjectId, sourceId, itemId, itemVersion, title, startMs, endMs, sourceVersion: 2,
            playbackHash: "sha256:" + createHash("sha256").update(wav).digest("hex"),
          } });
        },
        matchedCutTranscript: (pin, clock) => Promise.resolve(matchingResearchCutTranscript(transcriptWorkspace, pin, clock)),
        stills: (projectId) => {
          if (!researchVisible || projectId.toLowerCase() !== loggedStill.researchProjectId.toLowerCase()) {
            return Promise.reject(new Error("The Research still project is no longer accessible."));
          }
          return Promise.resolve({ stills: [{ itemId: loggedStill.itemId, itemVersion: loggedStill.itemVersion,
            researchProjectId: loggedStill.researchProjectId, title: loggedStill.title, credit: loggedStill.credit, topics: [] }], nextOffset: null });
        },
        still: (projectId, itemId, itemVersion) => {
          if (!researchVisible || projectId.toLowerCase() !== loggedStill.researchProjectId.toLowerCase() ||
              itemId.toLowerCase() !== loggedStill.itemId.toLowerCase() || itemVersion !== loggedStill.itemVersion) {
            return Promise.reject(new Error("The Research still is no longer accessible."));
          }
          return Promise.resolve(structuredClone(loggedStill));
        },
        stillThumbnail: (projectId, itemId, itemVersion) => {
          if (!researchVisible || projectId.toLowerCase() !== loggedStill.researchProjectId.toLowerCase() ||
              itemId.toLowerCase() !== loggedStill.itemId.toLowerCase() || itemVersion !== loggedStill.itemVersion) {
            return Promise.reject(new Error("The Research still thumbnail is no longer accessible."));
          }
          return Promise.resolve({ mimeType: "image/webp", bytes: new Uint8Array(browserStillBytes) });
        },
        quotes: (projectId, offset) => Promise.resolve({
          quotes: researchVisible && projectId.toLowerCase() === loggedClip.projectId.toLowerCase()
            ? loggedQuotes.slice(offset, offset + 20).map((quote) => structuredClone(quote)) : [],
          nextOffset: null,
        }),
        quote: (projectId, quoteId) => {
          const quote = loggedQuotes.find((candidate) => candidate.itemId.toLowerCase() === quoteId.toLowerCase() &&
            candidate.researchProjectId.toLowerCase() === projectId.toLowerCase());
          if (!researchVisible || !quote) return Promise.reject(new Error("The Research quote is no longer accessible."));
          return Promise.resolve(structuredClone(quote));
        },
        quotePicture: (projectId, quote) => {
          const picture = quotePictures.get(quote.itemId);
          if (!researchVisible || projectId.toLowerCase() !== quote.researchProjectId.toLowerCase() || !picture) {
            return Promise.resolve(null);
          }
          return Promise.resolve(structuredClone(picture));
        },
        quoteThumbnail: (projectId, quote) => {
          const picture = quotePictures.get(quote.itemId);
          if (!researchVisible || projectId.toLowerCase() !== quote.researchProjectId.toLowerCase() || !picture) {
            return Promise.resolve(null);
          }
          return Promise.resolve({ mimeType: "image/webp", bytes: new Uint8Array(browserStillBytes) });
        },
        retainedQuotePicture: (picture) => {
          observedRetainedPins?.push(structuredClone(picture));
          return Promise.resolve(
            [...quotePictures.values()].some((candidate) => JSON.stringify(candidate) === JSON.stringify(picture))
              ? new Uint8Array(browserStillBytes) : null);
        },
        setQuoteDisplayText: (projectId, quoteId, expectedVersion, latestDisplayText) => {
          const quote = loggedQuotes.find((candidate) => candidate.itemId.toLowerCase() === quoteId.toLowerCase() &&
            candidate.researchProjectId.toLowerCase() === projectId.toLowerCase());
          if (!researchVisible || !quote || quote.itemVersion !== expectedVersion) {
            return Promise.reject(new Error("The Research quote changed before its display default was saved."));
          }
          quote.itemVersion += 1;
          quote.displayText = latestDisplayText;
          return Promise.resolve();
        },
      },
    });
  }

  async function restartHostAndDatabase(): Promise<void> {
    await host?.stop();
    host = undefined;
    await startHost();
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "vera-authoring-browser-"));
    databaseDirectory = join(directory, "pglite");
    authoringToken = randomBytes(32).toString("hex");
    const identityFile = join(directory, "identity.json");
    const subject = "browser-authoring-test-owner";
    await writeFile(identityFile, JSON.stringify({ version: 1, credentials: [{
      tokenSha256: createHash("sha256").update(authoringToken).digest("hex"),
      issuer: "urn:vera:stt:development-qa",
      subject,
    }] }), { mode: 0o600 });
    await chmod(identityFile, 0o600);
    config = {
      deploymentMode: "development-qa",
      bindHost: "127.0.0.1",
      port: await unusedLoopbackPort(),
      sourceSha: "a".repeat(40),
      databaseUrl: "postgresql://qa_test:synthetic@127.0.0.1:5432/vera_stt_qa_authoring_browser",
      databaseName: "vera_stt_qa_authoring_browser",
      databaseUser: "qa_test",
      identityFile,
      authoringToken,
    };
    await startHost();
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext();
    const page = await context.newPage();
    const startup = new Promise<never>((_resolve, reject) => {
      page.once("pageerror", reject);
      page.on("response", (response) => {
        const pathname = new URL(response.url()).pathname;
        if (pathname.endsWith(".js") && !response.ok()) reject(new Error(`${pathname}: HTTP ${response.status()}`));
      });
    });
    await Promise.race([startup, (async () => {
      await page.goto(`http://127.0.0.1:${config.port}/#launch=${host!.authoringLaunchCode!}`);
      await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    })()]);
    expect(new URL(page.url()).hash).toBe("");
    await page.close();
  }, 240_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await host?.stop();
    await rm(directory, { recursive: true, force: true });
  });

  it("#1394 keeps visible Library catalogs and uses one held count-only read on hidden tabs", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Library badge count-only browser fixture");
      // The single visible synthetic Research project is sufficient for both
      // catalog selectors. Use a normal valid saved document without inventing
      // a media binding; the host tests cover active-project disambiguation.
      await saveDocumentFixture(page, projectId, documentFixture(projectId).document);

      const observed: Array<{ path: string; method: string }> = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/authoring/")) observed.push({ path: url.pathname + url.search, method: request.method() });
      });
      const countPath = `/authoring/research/${projectId}/library-counts`;
      const countPattern = `**${countPath}`;
      const researchPaths = () => observed.filter(({ path }) => path.startsWith(`/authoring/research/${projectId}/`))
        .map(({ path }) => path);
      const researchRequests = () => observed.filter(({ path }) => path.startsWith(`/authoring/research/${projectId}/`))
        .map(({ method, path }) => `${method} ${path}`);
      const requestEvidence: Record<string, unknown> = {};
      const assertNoWrites = () => expect(observed.filter(({ path }) => path.startsWith("/authoring/"))
        .every(({ method }) => method === "GET")).toBe(true);

      // Default Library is visible: keep the existing full clip and quote reads.
      await page.goto(`${origin}/next/?project=${projectId}`);
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      expect(researchPaths()).toContain(`/authoring/research/${projectId}/projects`);
      expect(researchPaths()).toContain(`/authoring/research/${projectId}/projects/${loggedClip.projectId}/clips`);
      expect(researchPaths()).toContain(`/authoring/research/${projectId}/projects/${loggedClip.projectId}/quotes?offset=0`);
      expect(researchPaths()).not.toContain(countPath);
      requestEvidence.default = researchRequests();
      await expect.poll(() => page.locator("[data-foot-btn]").getAttribute("aria-label")).toBe("Library, 3 quotes and 1 clips. Closes the library panel.");
      await expect.poll(() => page.locator("[data-fpcount]").textContent()).toBe("4");
      assertNoWrites();

      // Stash holds the count GET. The page must not reach ready before it settles.
      observed.length = 0;
      let releaseCount: () => void = () => undefined;
      const countGate = new Promise<void>((resolve) => { releaseCount = resolve; });
      await page.route(countPattern, async (route) => { await countGate; await route.continue(); });
      const countRequest = page.waitForRequest((request) => new URL(request.url()).pathname === countPath);
      const countResponse = page.waitForResponse((response) => new URL(response.url()).pathname === countPath);
      await page.goto(`${origin}/next/?project=${projectId}&panel=stash`);
      await countRequest;
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("loading");
      releaseCount();
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      const stashResponse = await countResponse;
      const stashBody: unknown = await stashResponse.json();
      await page.unroute(countPattern);
      expect(stashResponse.status()).toBe(200);
      expect(stashBody).toEqual({ quotes: 3, clips: 1 });
      expect(researchPaths()).toEqual([countPath]);
      requestEvidence.stash = { requests: researchRequests(), status: stashResponse.status(), body: stashBody };
      await expect.poll(() => page.locator("[data-foot-btn]").getAttribute("aria-label")).toBe("Library, 3 quotes and 1 clips. Opens the library panel.");
      await expect.poll(() => page.locator("[data-fpcount]").textContent()).toBe("4");
      await page.locator("[data-undo]").waitFor({ state: "visible" });
      assertNoWrites();

      const beforeResize = observed.length;
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect.poll(() => page.locator("#next-z11-row2 [data-df-variant]").getAttribute("data-df-variant")).toBe("1024x768");
      expect(observed.length).toBe(beforeResize);
      requestEvidence.stashAfterResize = { requests: researchRequests(), additionalRequests: observed.length - beforeResize };

      // Comments is also hidden and uses the same count-only route, not either catalog.
      observed.length = 0;
      const commentsResponsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === countPath);
      await page.goto(`${origin}/next/?project=${projectId}&panel=comments`);
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      const commentsResponse = await commentsResponsePromise;
      const commentsBody: unknown = await commentsResponse.json();
      expect(commentsResponse.status()).toBe(200);
      expect(commentsBody).toEqual({ quotes: 3, clips: 1 });
      expect(researchPaths()).toEqual([countPath]);
      requestEvidence.comments = { requests: researchRequests(), status: commentsResponse.status(), body: commentsBody };
      await expect.poll(() => page.locator("[data-foot-btn]").getAttribute("aria-label")).toBe("Library, 3 quotes and 1 clips. Opens the library panel.");
      assertNoWrites();

      // A denied count remains unknown rather than becoming an empty Library.
      observed.length = 0;
      await page.route(countPattern, (route) => route.fulfill({ status: 403, contentType: "application/json",
        body: JSON.stringify({ error: "research_project_forbidden" }) }));
      const deniedResponsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === countPath);
      await page.goto(`${origin}/next/?project=${projectId}&panel=stash`);
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      const deniedResponse = await deniedResponsePromise;
      const deniedBody: unknown = await deniedResponse.json();
      expect(deniedResponse.status()).toBe(403);
      expect(deniedBody).toEqual({ error: "research_project_forbidden" });
      expect(researchPaths()).toEqual([countPath]);
      requestEvidence.denied = { requests: researchRequests(), status: deniedResponse.status(), body: deniedBody };
      await expect.poll(() => page.locator("[data-foot-btn]").getAttribute("aria-label")).toBe("Library, count unavailable. Opens the library panel.");
      expect(await page.locator("[data-fpcount]").count()).toBe(0);
      assertNoWrites();
      await page.unroute(countPattern);

      // A synthetic Viewer access response decides what the page may show.
      observed.length = 0;
      const accessPattern = `**/authoring/projects/${projectId}/access`;
      await page.route(accessPattern, (route) => route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ actorId: randomUUID(), role: "viewer", membershipVersion: 1 }) }));
      // #2229: a Viewer reads Stash, so its Library is hidden and only counted, as for an editor.
      const viewerCount = page.waitForResponse((response) => new URL(response.url()).pathname === countPath);
      await page.goto(`${origin}/next/?project=${projectId}&panel=stash`);
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      await viewerCount;
      expect(researchPaths()).toEqual([countPath]);
      expect(await page.locator("[data-cmt-stash]").count()).toBe(1);
      observed.length = 0;
      await page.goto(`${origin}/next/?project=${projectId}`);
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      await page.unroute(accessPattern);
      expect(researchPaths()).toContain(`/authoring/research/${projectId}/projects/${loggedClip.projectId}/clips`);
      expect(researchPaths()).toContain(`/authoring/research/${projectId}/projects/${loggedClip.projectId}/quotes?offset=0`);
      expect(researchPaths()).not.toContain(countPath);
      requestEvidence.viewer = researchRequests();
      await expect.poll(() => page.locator("[data-foot-btn]").getAttribute("aria-label")).toBe("Library, 3 quotes and 1 clips. Closes the library panel.");
      assertNoWrites();
      console.log("#1394 synthetic Chromium request evidence:", JSON.stringify(requestEvidence));
    } finally {
      await page.close();
    }
  }, 90_000);

  it("DF-65 creates and reopens a saved script at the rebuilt root, with classic access retained", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      await page.goto(origin);
      await page.locator("#new-project-title").fill("Cutover fixture");
      await page.locator("#new-project-form button[type=submit]").click();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const projectId = new URL(page.url()).searchParams.get("project")!;
      expect(projectId).toBeTruthy();
      expect(new URL(page.url()).pathname).toBe("/");
      expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(projectId);
      expect(await page.title()).toBe("Cutover fixture · VERA Authoring");
      await page.getByRole("button", { name: "Add row", exact: true }).click();
      await page.locator("[data-prose][contenteditable]").waitFor();
      await page.keyboard.type("Saved at the rebuilt address");
      await expect.poll(async () => {
        const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
        return (saved.body as SavedDocument).document.activeDraft.blocks[0];
      }).toMatchObject({ text: "Saved at the rebuilt address" });
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await page.locator("[data-prose]").first().innerText()).toBe("Saved at the rebuilt address");
      // The chooser may paint before its module loads. Holding that module must
      // leave the classic shortcut inert rather than navigate to an unrelated chooser.
      let releaseChooser = () => {};
      const chooserHeld = new Promise<void>((resolve) => { releaseChooser = resolve; });
      const chooserModule = (url: URL) => url.pathname === "/app.js";
      await page.route(chooserModule, async (route) => { await chooserHeld; await route.continue(); });
      try {
        await page.locator("[data-vera-home]").click();
        await page.locator("#home-view").waitFor({ state: "visible" });
        expect(await page.locator("#other-editor").getAttribute("href")).toBeNull();
        expect(await page.locator("#other-editor").getAttribute("aria-disabled")).toBe("true");
        expect(await page.locator("#open-project-form button[type=submit]").isDisabled()).toBe(true);
      } finally { releaseChooser(); }
      await expect.poll(() => page.locator("#open-script-link").inputValue()).toBe(projectId);
      await expect.poll(() => page.locator("#other-editor").getAttribute("href")).toBe(`/classic?project=${projectId}`);
      await page.unroute(chooserModule);
      await page.locator("#other-editor").click();
      await page.locator("#script-rows").waitFor({ state: "visible" });
      expect(new URL(page.url()).pathname).toBe("/classic");
      expect(new URL(page.url()).searchParams.get("project")).toBe(projectId);
      await page.reload();
      await page.locator("#script-rows").waitFor({ state: "visible" });
      await page.goto(origin);
      await page.locator("#open-script-link").fill(`${origin}/next/?project=${projectId}`);
      await page.locator("#open-project-form button[type=submit]").click();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
      expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(projectId);
      await page.goto(`${origin}/next/?project=${projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(projectId);
    } finally { await page.close(); }
  }, 90_000);

  it("#700 names the app Authoring on home and saved-script entry points", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      await page.goto(origin + "/classic");
      const eyebrow = page.locator("#home-view .eyebrow");
      await eyebrow.waitFor({ state: "visible" });
      expect(await eyebrow.innerText()).toBe("VERA · AUTHORING");
      expect(await page.title()).toBe("VERA Authoring");

      const title = "Naming fixture";
      const projectId = await createProject(page, origin, title);
      const scriptUrl = page.url();
      expect(new URL(scriptUrl).searchParams.get("project")).toBe(projectId);
      expect(await page.title()).toBe(`${title} · VERA Authoring`);
      // Hold app.js so the home page is on screen before its form handlers exist: neither button may
      // accept a click then, because the browser would block the native submission and do nothing.
      let releaseApp = () => {};
      const appHeld = new Promise<void>((resolve) => { releaseApp = resolve; });
      await page.route("**/app.js", async (route) => { await appHeld; await route.continue(); });
      await page.locator("#project-home").click();
      await eyebrow.waitFor({ state: "visible" });
      expect(await page.title()).toBe("VERA Authoring");
      const startScript = page.locator("#new-project-form button[type=submit]");
      const openScript = page.locator("#open-project-form button[type=submit]");
      await page.locator("#open-script-link").fill(scriptUrl);
      expect(await startScript.isDisabled()).toBe(true);
      expect(await openScript.isDisabled()).toBe(true);
      releaseApp();
      await openScript.click();
      await page.locator("#script-rows").waitFor({ state: "visible" });
      expect(page.url()).toBe(scriptUrl);
      expect(await page.title()).toBe(`${title} · VERA Authoring`);
      await page.goto(scriptUrl);
      await page.locator("#script-rows").waitFor({ state: "visible" });
      expect(await page.title()).toBe(`${title} · VERA Authoring`);
    } finally {
      await page.close();
    }
  }, 90_000);

  it("#647 chooses a validated quote default, reloads it and refuses stale settings", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Quote template fixture");
      const choice: SelectableQuoteTemplate = { projectId, projectRevisionId: "revision_" + "d".repeat(24),
        settingSha256: "sha256:" + "a".repeat(64), displayName: "Separate quote", revisionLabel: "r2", attribution: "separate" };
      quoteTemplateChoices.set(projectId, [choice]);
      const before = await appRequest(page, `/authoring/projects/${projectId}/document`);
      await page.locator("#open-quote-template").click();
      const select = page.locator("#quote-template-choice");
      await expect.poll(() => select.inputValue()).toBe("");
      await select.selectOption(choice.projectRevisionId);
      await page.locator("#quote-template-save").click();
      await expect.poll(() => page.locator("#quote-template-status").innerText()).toContain("Saved");
      await page.locator("#quote-template-close").click();
      await page.locator("#open-quote-template").click();
      await expect.poll(() => select.inputValue()).toBe(choice.projectRevisionId);
      expect(await select.locator("option:checked").innerText()).toContain("separate attribution");
      const path = `/authoring/projects/${projectId}/settings`;
      const settingsView = (await appRequest(page, path)).body as { settingsRevision: number; settings: Record<string, unknown> };
      expect((await appRequest(page, path, "PUT", {
        expectedSettingsRevision: settingsView.settingsRevision, clientMutationId: randomUUID(), settings: { ...settingsView.settings, hideEncodedBars: true },
      })).status).toBe(200);
      await select.selectOption("");
      await page.locator("#quote-template-save").click();
      await expect.poll(() => page.locator("#quote-template-status").innerText()).toContain("Project settings changed");
      await page.locator("#quote-template-close").click();
      await page.locator("#open-quote-template").click();
      await expect.poll(() => select.inputValue()).toBe(choice.projectRevisionId);
      await select.selectOption("");
      await page.locator("#quote-template-save").click();
      await expect.poll(() => page.locator("#quote-template-status").innerText()).toContain("Saved");
      const saved = (await appRequest(page, path)).body as { settings: Record<string, unknown> };
      expect(saved.settings.hideEncodedBars).toBe(true);
      expect(saved.settings).not.toHaveProperty("quoteTemplateProjectRevisionId");
      expect(await appRequest(page, `/authoring/projects/${projectId}/document`)).toEqual(before);
    } finally {
      await page.close();
    }
  });

  it("#790 mounts History with the existing local authoring session and persists an exact checkpoint", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      await page.setViewportSize({ width: 1024, height: 768 });
      const projectId = await createProject(page, origin, "Local History fixture");
      await page.locator("#open-stash").click();
      await expect.poll(() => page.locator("#stash-panel").evaluate(el =>
        el.getBoundingClientRect().top >= document.querySelector(".app-bar")!.getBoundingClientRect().bottom)).toBe(true);
      await page.locator("#open-sorting").click({ trial: true });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.locator("#open-stash").click();
      const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
      expect(saved.status).toBe(200);
      const head = saved.body as SavedDocument;
      const panel = page.locator("#history-panel");
      await page.locator("#open-history").click();
      await expect.poll(() => panel.locator(`[data-revision="${head.revision}"]`).count()).toBe(1);
      await panel.getByRole("textbox").fill("Local saved cut");
      const created = page.waitForResponse(r => r.url().endsWith(`/authoring/projects/${projectId}/checkpoints`) && r.request().method() === "POST");
      await panel.getByRole("button", { name: "Save checkpoint" }).click();
      const response = await created;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toMatchObject({ sourceRevision: head.revision });
      const receipt = await response.json() as { checkpointId: string; sourceDigest: string };
      expect(receipt.sourceDigest).toBe(head.digest);
      await page.reload();
      await page.locator("#open-history").click();
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(() => page.locator("#history-sidebar").evaluate(el =>
        el.getBoundingClientRect().top >= document.querySelector(".app-bar")!.getBoundingClientRect().bottom)).toBe(true);
      const checkpoint = panel.locator(`[data-checkpoint-id="${receipt.checkpointId}"]`);
      await expect.poll(() => checkpoint.innerText()).toContain("Local saved cut");
      await checkpoint.getByRole("button", { name: "Compare with now" }).click();
      await expect.poll(() => panel.locator(".history-compare").innerText()).toContain("No changes between these saved revisions.");
      expect(await panel.locator(".history-compare").innerText()).toContain("Local saved cut");
      expect((await appRequest(page, `/authoring/projects/${projectId}/document`)).body).toEqual(head);
    } finally { await page.close(); }
  });

  it("downloads the exact saved #37 text and sidecar bytes with matching hashes: directions in the text, Stash and notes in neither", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Saved prompter pair");
    const initial = await appRequest(page, `/authoring/projects/${projectId}/document`);
    const document = prompterBrowserFixture((initial.body as SavedDocument).document);
    // Everything else a script can hold in private, beside the fixture's parked note.
    const parkedDirectionId = randomUUID();
    document.stash![0]!.rows.push({ type: "direction", id: parkedDirectionId, orderKey: "parked-2",
      text: "STASH DIRECTION PRIVATE", buildBehavior: "none", version: 1 });
    document.stashOutline!.push({ rowId: parkedDirectionId, kind: "row", parentRowId: null, sectionId: null });
    document.activeDraft.blocks.push({ type: "note_draft", id: randomUUID(), orderKey: "3",
      text: "DRAFT NOTE PRIVATE", state: "excluded", version: 1 });
    document.activeDraft.supportingItems = [{ id: randomUUID(), version: 1, orderKey: "note", role: "editor_note",
      content: "PRODUCTION NOTE PRIVATE", placement: { kind: "unplaced", reason: "Synthetic" } }];
    await saveDocumentFixture(page, projectId, document);
    let prepareRequests = 0;
    page.on("request", (request) => {
      if (request.url().endsWith(`/${projectId}/prompter-export`) && request.method() === "POST") prepareRequests += 1;
    });
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("ready to download");
    const saved = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const expected = exportPrompter(saved.document, {
      includeSectionNavigation: false, includeBeatNumbers: false,
    });
    expect(expected.ok).toBe(true);
    if (!expected.ok) throw new Error("The saved fixture must be exportable");
    expect(await page.locator("#prompter-snapshot").textContent()).toContain(saved.digest);
    const downloadText = page.waitForEvent("download");
    await page.locator("#download-prompter-text").click();
    const textFile = await downloadText;
    expect(textFile.suggestedFilename()).toBe(`vera-prompter-r${saved.revision}.txt`);
    const textBytes = await readFile(await textFile.path());
    expect(textBytes.equals(Buffer.from(expected.text, "utf8"))).toBe(true);
    const downloadSidecar = page.waitForEvent("download");
    await page.locator("#download-prompter-sidecar").click();
    const sidecarFile = await downloadSidecar;
    expect(sidecarFile.suggestedFilename()).toBe(`vera-prompter-r${saved.revision}.beats.json`);
    const sidecarBytes = await readFile(await sidecarFile.path());
    expect(sidecarBytes.equals(Buffer.from(expected.sidecarJson, "utf8"))).toBe(true);
    expect(prepareRequests).toBe(1); // Both independent clicks consume the one pinned HTTP response.
    const sha256 = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    expect(await page.locator("#prompter-text-hash").textContent()).toBe(sha256(textBytes));
    expect(await page.locator("#prompter-sidecar-hash").textContent()).toBe(sha256(sidecarBytes));
    const sidecar = JSON.parse(sidecarBytes.toString("utf8")) as {
      sourceDocument: { liveHeadSequence: number };
    };
    expect(sidecar.sourceDocument.liveHeadSequence)
      .toBe(saved.document.liveHeadSequence);
    // Every active direction is in the text, in square brackets, where it sits (TL#2009). Nothing else is added.
    expect(textBytes.toString("utf8")).toBe("[OC] Spoken words. Another sentence!\n\n[NEVER SPEAK THIS DIRECTION]\n");
    // Saved with the script, so its absence below means something.
    expect(JSON.stringify(saved.document).match(/STASH PRIVATE|(?:STASH DIRECTION|DRAFT NOTE|PRODUCTION NOTE) PRIVATE/gu)).toHaveLength(4);
    expect(textBytes.toString("utf8")).not.toMatch(/PRIVATE|\[SECTION:|\[BEAT /u);
    // The companion data is spoken words only: takes are matched against it.
    expect(sidecarBytes.toString("utf8")).not.toMatch(/PRIVATE|NEVER SPEAK THIS DIRECTION/u);

    await page.locator("#prompter-sections").check();
    await page.locator("#prompter-beats").check();
    await expect.poll(() => page.locator("#download-prompter-text").isDisabled()).toBe(true);
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("ready to download");
    const withOptions = exportPrompter(saved.document, {
      includeSectionNavigation: true, includeBeatNumbers: true,
    });
    expect(withOptions.ok).toBe(true);
    if (!withOptions.ok) throw new Error("Fixture must support prompter options");
    const optionalTextDownload = page.waitForEvent("download");
    await page.locator("#download-prompter-text").click();
    const optionalText = await optionalTextDownload;
    expect(await readFile(await optionalText.path())).toEqual(Buffer.from(withOptions.text, "utf8"));
    expect(withOptions.text).toContain("[SECTION: Act One]");
    expect(withOptions.text).toContain("[BEAT ");
    expect(withOptions.text).toContain("[NEVER SPEAK THIS DIRECTION]");
    expect(withOptions.text).not.toContain("PRIVATE");
    expect(withOptions.sidecarJson).not.toMatch(/PRIVATE|NEVER SPEAK THIS DIRECTION/u);
    const optionalSidecarDownload = page.waitForEvent("download");
    await page.locator("#download-prompter-sidecar").click();
    const optionalSidecar = await optionalSidecarDownload;
    expect(await readFile(await optionalSidecar.path())).toEqual(Buffer.from(withOptions.sidecarJson, "utf8"));
    expect(prepareRequests).toBe(2); // Settings require a new Prepare, not new download requests.
    await page.locator("#close-prompter").click();
    expect(await page.locator("#open-prompter").evaluate((el) => el === el.ownerDocument.activeElement)).toBe(true);
    await page.close();
  });

  it("does not undo the saved script with keyboard shortcuts while the prompter dialog is open", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Prompter modal undo isolation");
    const initial = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    await saveDocumentFixture(page, projectId, prompterBrowserFixture(initial.document));
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator('[data-row-kind="narration"] [data-narration-editor]').first();
    await editor.focus();
    await editor.press("End");
    await editor.press("x");
    await expect.poll(async () => {
      const saved = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      return saved.document.activeDraft.blocks.find((block) => block.type === "narration")?.text;
    }).toContain("sentence!x");
    const beforeDialog = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-prompter").click();
    await page.locator("#prompter-sections").check();
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Meta+z");
    // The old global Undo listener used to autosave a hidden script reversal.
    await page.waitForTimeout(1_000);
    const afterDialog = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    expect(afterDialog.revision).toBe(beforeDialog.revision);
    expect(afterDialog.digest).toBe(beforeDialog.digest);
    expect(afterDialog.document).toEqual(beforeDialog.document);
    expect(await page.locator("#prompter-dialog").evaluate((element) => (element as HTMLDialogElement).open)).toBe(true);
    await page.close();
  });

  it("blocks prepared downloads during an unsaved edit, a pending PUT, and a conflict; reload recovers", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Prompter unsafe states");
    const initial = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    await saveDocumentFixture(page, projectId, prompterBrowserFixture(initial.document));
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#download-prompter-text").isEnabled()).toBe(true);
    let releasePut: () => void = () => undefined;
    const heldPut = new Promise<void>((resolve) => { releasePut = resolve; });
    let intercepted = false;
    await page.route(`**/authoring/projects/${projectId}/document`, async (route) => {
      if (route.request().method() === "PUT" && !intercepted) {
        intercepted = true;
        await heldPut;
      }
      await route.continue();
    });
    // The modal must be closed to type; closing it also clears the pinned pair.
    const editor = page.locator('[data-row-kind="narration"] [data-narration-editor]').first();
    // Native close is queued: focus may already have moved to the editor when
    // its close event arrives. That event must not steal the next keystroke.
    await editor.evaluate((target) => new Promise<void>((resolve) => {
      const dialog = document.querySelector<HTMLDialogElement>("#prompter-dialog")!;
      dialog.addEventListener("close", () => resolve(), { once: true });
      dialog.close();
      (target as HTMLElement).focus();
    }));
    expect(await editor.evaluate((target) => target === document.activeElement)).toBe(true);
    await editor.press("End");
    await editor.press("x");
    await expect.poll(() => intercepted).toBe(true);
    await expect.poll(() => page.locator("#open-prompter").isDisabled()).toBe(true);
    releasePut();
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-prompter").click();
    await expect.poll(() => page.locator("#download-prompter-text").isDisabled()).toBe(true);
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#download-prompter-text").isEnabled()).toBe(true);
    await page.locator("#close-prompter").click();
    await page.unroute(`**/authoring/projects/${projectId}/document`);

    // A second writer updates the saved head without notifying this tab.
    const latest = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const changed = structuredClone(latest.document);
    changed.title = "Remote changed the script";
    expect((await appRequest(page, `/authoring/projects/${projectId}/document`, "PUT", {
      expectedRevision: latest.revision, clientMutationId: randomUUID(), document: changed,
    })).status).toBe(200);
    await editor.focus();
    await editor.press("End");
    await editor.press("y");
    await expect.poll(() => page.locator("#save-status").textContent()).toContain("newer script");
    await expect.poll(() => page.locator("#open-prompter").isDisabled()).toBe(true);
    await page.reload();
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#download-prompter-text").isEnabled()).toBe(true);
    await page.close();
  });

  it("reports a 409 stale head without allowing either download", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Prompter stale and invalid");
    const original = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    await saveDocumentFixture(page, projectId, prompterBrowserFixture(original.document));
    await page.goto(`${origin}/classic?project=${projectId}`);
    const current = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const changed = structuredClone(current.document);
    changed.title = "An updated title elsewhere";
    expect((await appRequest(page, `/authoring/projects/${projectId}/document`, "PUT", {
      expectedRevision: current.revision, clientMutationId: randomUUID(), document: changed,
    })).status).toBe(200);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("Reload the script");
    await expect.poll(() => page.locator("#download-prompter-text").isDisabled()).toBe(true);
    await expect.poll(() => page.locator("#download-prompter-sidecar").isDisabled()).toBe(true);
    await page.close();
  });

  it("prepares and downloads a script with no camera choice, labeled OC", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Prompter without a camera choice");
    const initial = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const open = prompterBrowserFixture(initial.document);
    const narration = open.activeDraft.blocks.find((block) => block.type === "narration");
    if (narration?.type !== "narration" || !narration.primaryVisualSequence) throw new Error("Missing narration");
    narration.primaryVisualSequence.slots = [];
    await saveDocumentFixture(page, projectId, open);
    // No camera choice is unfinished writing, not a damaged script: it no longer blocks (TL#2009).
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("ready to download");
    const openDownload = page.waitForEvent("download");
    await page.locator("#download-prompter-text").click();
    expect((await readFile(await (await openDownload).path())).toString("utf8"))
      .toBe("[OC] Spoken words. Another sentence!\n\n[NEVER SPEAK THIS DIRECTION]\n");
    await expect.poll(() => page.locator("#download-prompter-sidecar").isEnabled()).toBe(true);
    await page.close();
  });

  it("reports 422 validation for clashing recording IDs without allowing either download", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Prompter clashing recording IDs");
    const initial = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    // Two recording passages with one ID could send a take to the wrong line, so that is still refused.
    await saveDocumentFixture(page, projectId, withClashingPassage(prompterBrowserFixture(initial.document)));
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("Prompter validation failed");
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("distinct UUID identities");
    await expect.poll(() => page.locator("#download-prompter-text").isDisabled()).toBe(true);
    await expect.poll(() => page.locator("#download-prompter-sidecar").isDisabled()).toBe(true);
    await page.close();
  });

  it("drops delayed export responses after settings change and project navigation; empty narration is honest", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Delayed prompter response");
    const initial = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    await saveDocumentFixture(page, projectId, prompterBrowserFixture(initial.document));
    await page.goto(`${origin}/classic?project=${projectId}`);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let intercepted = false;
    await page.route(`**/authoring/projects/${projectId}/prompter-export`, async (route) => {
      const response = await route.fetch();
      intercepted = true;
      await held;
      await route.fulfill({ response });
    });
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => intercepted).toBe(true);
    await page.locator("#prompter-beats").check();
    release();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("Settings changed");
    await expect.poll(() => page.locator("#prepare-prompter").isEnabled()).toBe(true);
    await expect.poll(() => page.locator("#download-prompter-text").isDisabled()).toBe(true);
    await page.locator("#close-prompter").click();
    await page.unroute(`**/authoring/projects/${projectId}/prompter-export`);
    const emptyProjectId = await createProject(page, origin, "Empty narration export");

    // A response belonging to a different project must not surface after navigation.
    await page.goto(`${origin}/classic?project=${projectId}`);
    let releaseNavigation: () => void = () => undefined;
    const heldNavigation = new Promise<void>((resolve) => { releaseNavigation = resolve; });
    let navigationIntercepted = false;
    await page.route(`**/authoring/projects/${projectId}/prompter-export`, async (route) => {
      const response = await route.fetch();
      navigationIntercepted = true;
      await heldNavigation;
      await route.fulfill({ response }).catch(() => { /* Navigation may cancel the old request. */ });
    });
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => navigationIntercepted).toBe(true);
    await page.goto(`${origin}/classic?project=${emptyProjectId}`);
    releaseNavigation();
    await expect.poll(() => page.locator("#script-title").textContent()).toContain("Empty narration export");
    expect(await page.locator("#prompter-dialog").evaluate((el) => (el as HTMLDialogElement).open)).toBe(false);
    expect(await page.locator("#prompter-ready").isHidden()).toBe(true);
    await page.locator("#open-prompter").click();
    await page.locator("#prepare-prompter").click();
    await expect.poll(() => page.locator("#prompter-status").textContent()).toContain("no spoken narration");
    await expect.poll(() => page.locator("#download-prompter-text").isEnabled()).toBe(true);
    const emptyDownload = page.waitForEvent("download");
    await page.locator("#download-prompter-text").click();
    expect(await readFile(await (await emptyDownload).path())).toEqual(Buffer.alloc(0));
    await page.close();
  });
  it("#78 parks a cited Research row with one saved revision, reloads and undoes the exact pinned row", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Extras saved row");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = researchNestedNote(810000);
    source.orderKey = "1";
    const section = model.activeDraft.blocks[0]!;
    const sibling = model.activeDraft.blocks[2]!;
    model.activeDraft.blocks[1] = source;
    const anchor = { kind: "word" as const, anchor: { blockId: source.id, tokenId: source.tokens[0]!.id,
      affinity: "before" as const, quotedWord: source.tokens[0]!.value, anchorVersion: 1 } };
    const citation = { id: randomUUID(), version: 1, orderKey: "citation", role: "citation" as const,
      content: "Synthetic source evidence", placement: { kind: "point" as const, anchor }, displayAttachment: anchor };
    model.activeDraft.supportingItems = [citation];
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    const before = await read();
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${source.id}"]`);
    const park = async () => {
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      await row.hover();
      await row.locator("[data-row-action-trigger]").click();
      await row.getByRole("menuitem", { name: "Stash row" }).click();
      await expect.poll(() => row.count()).toBe(0);
    };
    await park();
    const parked = await read();
    expect(parked.revision).toBe(before.revision + 1);
    expect(parked.document.activeDraft.blocks).toEqual([section, sibling]);
    expect(parked.document.activeDraft.supportingItems).toEqual([]);
    expect(parked.document.stash?.find((bundle) => bundle.rows.some((item) => item.id === source.id)))
      .toMatchObject({ rows: [source], supportingItems: [citation],
        originalGap: { sectionId: section.id, afterRowId: null, beforeRowId: sibling.id } });
    expect(parked.document.extras).toEqual([]);
    await page.getByRole("button", { name: "Undo Stash row", exact: true }).click();
    await expect.poll(() => row.count()).toBe(1);
    const undone = await read();
    expect(undone.revision).toBe(parked.revision + 1);
    expect(undone.document).toEqual(before.document);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    await park();
    const saved = await read();
    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await row.count()).toBe(0);
    expect(await read()).toEqual(saved);
    await page.close();
  }, 90_000);

  it("#1965 says that a duplicated saved row has no take choices", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Duplicate a chosen take");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = researchNestedNote(840000);
    source.orderKey = "1";
    model.activeDraft.blocks[1] = source;
    const spoken = source.tokens.filter((token) => token.spoken !== false);
    const chosen = applyRowEditV2(model, model.rowEditRevision ?? 0, { kind: "edit_presenter_choices", changes: [
      { kind: "use_reading", rowId: source.id, id: randomUUID(), words: { startTokenId: spoken[0]!.id, endTokenId: spoken.at(-1)!.id },
        readingId: randomUUID(), from: 0, to: spoken.length - 1, chosenBy: "editor" },
    ] });
    expect(chosen.ok, JSON.stringify(chosen.diagnostics)).toBe(true);
    const parked = applyRowEditV2(chosen.document, chosen.document.rowEditRevision ?? 0, {
      kind: "stash_rows", rowIds: [source.id], bundleId: randomUUID(),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    await saveDocumentFixture(page, projectId, parked.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-stash").click();
    await page.locator(`[data-stash-row-id="${source.id}"]`).getByRole("button", { name: /^Duplicate as new/ }).click();
    await page.getByRole("button", { name: "Duplicate as new", exact: true }).click();
    await expect.poll(() => page.locator("[data-stash-status]").innerText()).toBe(
      "New copy placed; original kept in Stash. The copy has no take choices. The saved original keeps them.");
    await page.close();
  }, 90_000);

  it("#1965 Retry says that a duplicated saved row has no take choices after a lost first answer", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Duplicate a chosen take");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = researchNestedNote(840000);
    source.orderKey = "1";
    model.activeDraft.blocks[1] = source;
    const spoken = source.tokens.filter((token) => token.spoken !== false);
    const chosen = applyRowEditV2(model, model.rowEditRevision ?? 0, { kind: "edit_presenter_choices", changes: [
      { kind: "use_reading", rowId: source.id, id: randomUUID(), words: { startTokenId: spoken[0]!.id, endTokenId: spoken.at(-1)!.id },
        readingId: randomUUID(), from: 0, to: spoken.length - 1, chosenBy: "editor" },
    ] });
    expect(chosen.ok, JSON.stringify(chosen.diagnostics)).toBe(true);
    const parked = applyRowEditV2(chosen.document, chosen.document.rowEditRevision ?? 0, {
      kind: "stash_rows", rowIds: [source.id], bundleId: randomUUID(),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    await saveDocumentFixture(page, projectId, parked.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-stash").click();
    const relay = await context.newPage();
    await relay.goto(origin);
    let deliveries = 0;
    await page.route(`**/projects/${projectId}/document/extras-operations`, async (route) => {
      const result = await appRequest(relay, `/authoring/projects/${projectId}/document/extras-operations`, "POST",
        route.request().postDataJSON());
      deliveries += 1;
      if (deliveries === 1) await route.abort();
      else await route.fulfill({ status: result.status, json: result.body });
    });
    await page.locator(`[data-stash-row-id="${source.id}"]`).getByRole("button", { name: /^Duplicate as new/ }).click();
    await page.getByRole("button", { name: "Duplicate as new", exact: true }).click();
    await expect.poll(() => page.locator("#save-status").innerText()).toContain("delivery is unconfirmed");
    await page.locator("#retry-save").click();
    await expect.poll(() => page.locator("[data-stash-status]").innerText()).toBe(
      "New copy placed; original kept in Stash. The copy has no take choices. The saved original keeps them.");
    expect(deliveries).toBe(2);
    await relay.close();
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])("#78 restores and duplicates a cited Research row at an exact gap in another section ($width x $height)", async (viewport) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    const projectId = await createProject(page, origin, "Extras restore and duplicate");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = researchNestedNote(820000);
    source.orderKey = "1";
    model.activeDraft.blocks[1] = source;
    const targetSection = { type: "section" as const, id: randomUUID(), title: "Act Two", orderKey: "3", version: 1 };
    const target = researchNestedNote(830000);
    target.orderKey = "4";
    target.text = "Look closer";
    model.activeDraft.blocks.push(targetSection, target);
    const anchor = { kind: "word" as const, anchor: { blockId: source.id, tokenId: source.tokens[0]!.id,
      affinity: "before" as const, quotedWord: source.tokens[0]!.value, anchorVersion: 1 } };
    const citation = { id: randomUUID(), version: 1, orderKey: "citation", role: "citation" as const,
      content: "Synthetic citation", placement: { kind: "point" as const, anchor }, displayAttachment: anchor };
    model.activeDraft.supportingItems = [citation];
    const parked = applyRowEditV2(model, model.rowEditRevision ?? 0, {
      kind: "stash_rows", rowIds: [source.id], bundleId: randomUUID(),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    await saveDocumentFixture(page, projectId, parked.document);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    const before = await read();
    const open = async () => {
      await page.goto(`${origin}/classic?project=${projectId}`);
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      await page.locator("#open-stash").click();
    };
    await open();
    const entry = page.locator(`[data-stash-row-id="${source.id}"]`);
    const restore = entry.getByRole("button", { name: /^Restore/ });
    const duplicate = entry.getByRole("button", { name: /^Duplicate as new/ });
    const chooser = page.locator("#stash-saved-destination");
    const status = page.locator("[data-stash-status]");
    expect(await entry.locator(".stash-entry-origin").innerText()).toContain("Act One · Original gap available");
    await restore.focus();
    await restore.press("Enter");
    expect(await chooser.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await chooser.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 0;
    })).toBe(true);
    expect(await chooser.locator("option:checked").innerText()).toContain("Act One");
    await chooser.press("Escape");
    expect(await restore.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await read()).toEqual(before);
    await restore.click();
    await chooser.selectOption({ label: "Act Two — Before Look closer" });
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect.poll(() => entry.count()).toBe(0);
    const restored = await read();
    expect(restored.revision).toBe(before.revision + 1);
    expect(restored.document.activeDraft.blocks.slice(-3)).toEqual([targetSection, source, target]);
    expect(restored.document.activeDraft.supportingItems).toEqual([citation]);
    expect(restored.document.stash?.some((bundle) => bundle.rows.some((row) => row.id === source.id))).toBe(false);
    await page.getByRole("button", { name: "Undo Restore saved row", exact: true }).click();
    await expect.poll(() => entry.count()).toBe(1);
    const undone = await read();
    expect(undone.document).toEqual(before.document);
    await open();
    await duplicate.click();
    await chooser.selectOption({ label: "Act Two — After Look closer" });
    await page.getByRole("button", { name: "Duplicate as new", exact: true }).click();
    await expect.poll(() => status.innerText()).toContain("original kept");
    const duplicated = await read();
    expect(duplicated.revision).toBe(undone.revision + 1);
    expect(duplicated.document.stash).toEqual(before.document.stash);
    expect(duplicated.document.stashOutline).toEqual(before.document.stashOutline);
    const copy = duplicated.document.activeDraft.blocks.at(-1);
    if (copy?.type !== "narration") throw new Error("Expected copied narration");
    expect(copy.id).not.toBe(source.id);
    expect(copy.text).toBe(source.text);
    expect(copy.tokens.map((token) => token.id)).not.toEqual(source.tokens.map((token) => token.id));
    expect(copy.primaryVisualSequence?.id).not.toBe(source.primaryVisualSequence?.id);
    const slot = copy.primaryVisualSequence?.slots[0];
    const original = source.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" ||
        original?.kind !== "content" || original.payload.kind !== "visual") throw new Error("Expected visual payload");
    expect(slot.id).not.toBe(original.id);
    expect(slot.payload.payloadId).not.toBe(original.payload.payloadId);
    expect(slot.payload.source).toEqual(original.payload.source);
    expect(slot.payload.researchClip).toEqual(original.payload.researchClip);
    const copiedCitation = duplicated.document.activeDraft.supportingItems[0]!;
    expect(copiedCitation.id).not.toBe(citation.id);
    expect(copiedCitation.placement).toMatchObject({ kind: "point", anchor: { anchor: {
      blockId: copy.id, tokenId: copy.tokens[0]!.id,
    } } });
    await open();
    expect(await read()).toEqual(duplicated);
    expect(await duplicate.count()).toBe(1);
    await page.close();
  }, 90_000);

  it.each([false, true])("#747 duplicates and undoes saved multi-card rows (cleared narration: %s)", async (cleared) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Saved pictures duplicate and Undo");
      const { document } = documentFixture(projectId);
      const source = document.activeDraft.blocks.find((block) => block.type === "visual_only");
      if (source?.type !== "visual_only" || !source.additionalVisuals?.length) throw new Error("Missing multi-card fixture");
      if (cleared) {
        const formerSlot = (visualId: string) => ({ id: randomUUID(), version: 1, visualId });
        source.clearedNarration = { id: randomUUID(), version: 1,
          slots: [formerSlot(source.payload.payloadId), formerSlot(source.additionalVisuals[0].payload.payloadId),
            ...source.additionalVisuals.slice(1).map(({ payload }) => formerSlot(payload.payloadId))] };
      }
      const model = prompterBrowserFixture(document);
      source.orderKey = "1";
      model.activeDraft.blocks[1] = source;
      const parked = applyRowEditV2(model, model.rowEditRevision ?? 0, {
        kind: "stash_rows", rowIds: [source.id], bundleId: randomUUID(),
      });
      expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
      await saveDocumentFixture(page, projectId, parked.document);
      const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      const before = await read();
      await page.goto(`${origin}/classic?project=${projectId}`);
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      await page.locator("#open-stash").click();
      const entry = page.locator(`[data-stash-row-id="${source.id}"]`);
      await entry.getByRole("button", { name: /^Duplicate as new/ }).click();
      await page.getByRole("button", { name: "Duplicate as new", exact: true }).click();
      await expect.poll(() => page.locator("[data-stash-status]").innerText()).toContain("original kept");
      const duplicated = await read();
      expect(duplicated.revision).toBe(before.revision + 1);
      expect(duplicated.document.stash).toEqual(before.document.stash);
      const copy = duplicated.document.activeDraft.blocks.find((block) => block.type === "visual_only");
      if (copy?.type !== "visual_only") throw new Error("Missing duplicate pictures");
      expect(copy.id).not.toBe(source.id);
      expect([copy, ...(copy.additionalVisuals ?? [])].map(({ visualOnlyTiming }) => visualOnlyTiming))
        .toEqual([source, ...source.additionalVisuals].map(({ visualOnlyTiming }) => visualOnlyTiming));
      await page.getByRole("button", { name: "Undo Duplicate saved row", exact: true }).click();
      await expect.poll(async () => (await read()).revision).toBe(duplicated.revision + 1);
      expect((await read()).document).toEqual(before.document);
      await expect.poll(() => page.locator("#undo").isDisabled()).toBe(true);
      await page.reload();
      await page.locator("#script-rows").waitFor({ state: "visible" });
      expect((await read()).document).toEqual(before.document);
    } finally {
      await page.close();
    }
  }, 90_000);

  it("#78 refuses an old chooser after Draft edits and a stale saved-head restore", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Extras stale chooser");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const saved = model.stash![0]!.rows[0];
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-stash").click();
    const entry = page.locator(`[data-stash-row-id="${saved.id}"]`);
    const restore = entry.getByRole("button", { name: /^Restore/ });
    const chooser = page.locator("#stash-saved-destination");
    await restore.click();
    expect(await chooser.inputValue()).toBe("");
    expect(await entry.locator(".stash-entry-origin").innerText()).toContain("not recorded");
    await chooser.selectOption("0");
    const editor = page.locator("[data-narration-editor]").first();
    await editor.focus();
    await editor.press("End");
    await editor.press("!");
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    const changed = await read();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect.poll(() => page.locator("[data-stash-status]").innerText()).toContain("changed");
    expect(await read()).toEqual(changed);
    expect(await entry.count()).toBe(1);
    await restore.click();
    await chooser.selectOption("0");
    const concurrent = structuredClone(changed.document);
    concurrent.title = "Concurrent title";
    expect((await appRequest(page, path, "PUT", { expectedRevision: changed.revision,
      clientMutationId: randomUUID(), document: concurrent })).status).toBe(200);
    const current = await read();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect.poll(() => page.locator("#save-status").innerText()).toContain("newer script");
    expect(await read()).toEqual(current);
    expect(await entry.count()).toBe(1);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    await page.close();
  }, 90_000);

  it("#78 places a compact clip, shows one group entry and refuses a crossing saved citation", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Extras compact placement");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const clip = researchOccurrence(840000, false);
    const first = model.stash![0]!.rows[0];
    const second = { ...first, id: randomUUID(), text: "Grouped companion" };
    model.stash!.push({ id: randomUUID(), rows: [second], supportingItems: [] });
    model.stashOutline!.push({ rowId: second.id, kind: "row", parentRowId: null, sectionId: null });
    model.stashGroups = [{ id: randomUUID(), rowIds: [first.id, second.id] }];
    model.stash!.push({ id: randomUUID(), rows: [clip], supportingItems: [] });
    model.stashOutline!.push({ rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null });
    const a = researchNestedNote(850000);
    const b = researchNestedNote(860000);
    model.stash!.push({ id: randomUUID(), rows: [a, b], supportingItems: [{
      id: randomUUID(), role: "reference", content: "Both rows", version: 1, orderKey: "cross",
      placement: { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: b.id } },
    }] });
    model.stashOutline!.push(...[a, b].map((row) => ({
      rowId: row.id, kind: "row" as const, parentRowId: null, sectionId: null,
    })));
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    const before = await read();
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    await page.locator("#open-stash").click();
    const entry = (id: string) => page.locator(`[data-stash-row-id="${id}"]`);
    expect(await entry(first.id).getByRole("button", { name: /^Edit group/u }).isVisible()).toBe(true);
    expect(await entry(second.id).count()).toBe(0);
    expect(await entry(first.id).getByRole("button", { name: /^Duplicate as new/u }).count()).toBe(0);
    await entry(a.id).getByRole("button", { name: /^Duplicate as new/ }).click();
    await page.locator("#stash-saved-destination").selectOption("0");
    await page.getByRole("button", { name: "Duplicate as new", exact: true }).click();
    await expect.poll(() => page.locator("[data-stash-status]").innerText()).toContain("Review saved references");
    expect(await read()).toEqual(before);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    await entry(clip.id).getByRole("button", { name: /^Place in script/ }).click();
    await page.locator("#stash-saved-destination").selectOption("0");
    await page.getByRole("button", { name: "Place in script", exact: true }).click();
    await expect.poll(() => entry(clip.id).count()).toBe(0);
    const placed = await read();
    expect(placed.revision).toBe(before.revision + 1);
    expect(placed.document.activeDraft.blocks.find((row) => row.id === clip.id))
      .toMatchObject({ id: clip.id, payload: clip.payload, researchClip: clip.researchClip });
    expect(placed.document.stashGroups).toEqual(before.document.stashGroups);
    expect(placed.document.stash?.filter((bundle) => bundle.rows.some((row) => [a.id, b.id].includes(row.id))))
      .toEqual(before.document.stash?.filter((bundle) => bundle.rows.some((row) => [a.id, b.id].includes(row.id))));
    await page.close();
  }, 90_000);

  it("#78 refuses during an ordinary PUT, retains exact lost-receipt retry and retries readback only", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Extras retries");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = model.activeDraft.blocks.find((block) => block.type === "narration")!;
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${source.id}"]`);
    let releasePut: () => void = () => undefined;
    const heldPut = new Promise<void>((resolve) => { releasePut = resolve; });
    let puts = 0;
    let failRead = false;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() === "PUT") {
        puts++;
        if (puts === 1) await heldPut;
      } else if (failRead) {
        failRead = false;
        await route.fulfill({ status: 503, json: { error: "service_unavailable" } });
        return;
      }
      await route.continue();
    });
    // Relay through a second enrolled Chromium page: route.fetch is a Node
    // request and does not carry genuine browser Fetch Metadata.
    const relay = await context.newPage();
    await relay.goto(origin);
    const bodies: Array<string | null> = [];
    await page.route(`**${path}/extras-operations`, async (route) => {
      bodies.push(route.request().postData());
      const result = await appRequest(relay, path + "/extras-operations", "POST",
        route.request().postDataJSON());
      if (result.status !== 200) {
        await route.fulfill({ status: result.status, json: result.body });
        return;
      }
      if (bodies.length === 1) await route.abort();
      else {
        failRead = true;
        await route.fulfill({ status: result.status, json: result.body });
      }
    });
    const editor = row.locator("[data-narration-editor]");
    await editor.focus();
    await editor.press("End");
    await editor.press("x");
    await expect.poll(() => puts).toBe(1);
    const park = async () => {
      await row.hover();
      await row.locator("[data-row-action-trigger]").click();
      await row.getByRole("menuitem", { name: "Stash row" }).click();
    };
    try {
      await park();
      expect(bodies).toHaveLength(0);
      expect(await page.locator("#save-status").innerText()).toContain("Finish saving");
    } finally {
      releasePut();
    }
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    const before = await read();
    await park();
    await expect.poll(() => page.locator("#save-status").innerText()).toContain("delivery is unconfirmed");
    expect(await row.count()).toBe(1);
    expect(await page.locator("#script-rows").evaluate((element) => (element as HTMLElement).inert)).toBe(true);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    await page.locator("#project-home").click();
    expect(new URL(page.url()).searchParams.get("project")).toBe(projectId);
    await page.keyboard.press("Control+z");
    expect(puts).toBe(1);
    await page.locator("#retry-save").click();
    await expect.poll(() => page.locator("#save-status").innerText()).toContain("Retry readback");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    await page.locator("#retry-save").click();
    await expect.poll(() => row.count()).toBe(0);
    expect(bodies).toHaveLength(2);
    expect(puts).toBe(1);
    const after = await read();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.document.stash?.flatMap((bundle) => bundle.rows).find((item) => item.id === source.id))
      .toEqual(before.document.activeDraft.blocks.find((item) => item.id === source.id));
    await relay.close();
    await page.close();
  }, 90_000);

  it("#78 refuses a stale saved-head park without a PUT or Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Extras CAS refusal");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = model.activeDraft.blocks.find((block) => block.type === "narration")!;
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    const before = (await appRequest(page, path)).body as SavedDocument;
    const changed = structuredClone(before.document);
    changed.title = "Concurrent saved script";
    expect((await appRequest(page, path, "PUT", { expectedRevision: before.revision,
      clientMutationId: randomUUID(), document: changed })).status).toBe(200);
    const current = (await appRequest(page, path)).body as SavedDocument;
    const row = page.locator(`[data-row-id="${source.id}"]`);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await row.getByRole("menuitem", { name: "Stash row" }).click();
    await expect.poll(() => page.locator("#save-status").innerText()).toContain("newer script");
    expect(await row.count()).toBe(1);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    expect((await appRequest(page, path)).body).toEqual(current);
    await page.close();
  }, 90_000);

  it("#78 refuses to install a receipt when readback has advanced to a newer saved head", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const relay = await context.newPage();
    await relay.goto(origin);
    const projectId = await createProject(page, origin, "Extras newer head");
    const model = prompterBrowserFixture(documentFixture(projectId).document);
    const source = model.activeDraft.blocks.find((block) => block.type === "narration")!;
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    let puts = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() === "PUT") puts++;
      await route.continue();
    });
    await page.route(`**${path}/extras-operations`, async (route) => {
      const receipt = await appRequest(relay, path + "/extras-operations", "POST", route.request().postDataJSON());
      if (receipt.status === 200) {
        const parked = (await appRequest(relay, path)).body as SavedDocument;
        const changed = structuredClone(parked.document);
        changed.title = "Another writer advanced the head";
        const update = await appRequest(relay, path, "PUT", { expectedRevision: parked.revision,
          clientMutationId: randomUUID(), document: changed });
        if (update.status !== 200) {
          await route.fulfill({ status: update.status, json: update.body });
          return;
        }
      }
      await route.fulfill({ status: receipt.status, json: receipt.body });
    });
    const row = page.locator(`[data-row-id="${source.id}"]`);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await row.getByRole("menuitem", { name: "Stash row" }).click();
    await expect.poll(() => page.locator("#save-status").innerText()).toContain("saved head changed");
    expect(await row.count()).toBe(1);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    expect(puts).toBe(0);
    const current = (await appRequest(relay, path)).body as SavedDocument;
    expect(current.document.title).toBe("Another writer advanced the head");
    expect(current.document.stash?.flatMap((bundle) => bundle.rows).some((item) => item.id === source.id)).toBe(true);
    const opened = context.waitForEvent("page");
    await page.locator("#conflict-open-saved").click();
    const savedPage = await opened;
    await savedPage.locator("#script-rows").waitFor({ state: "visible" });
    expect(await savedPage.locator(`[data-row-id="${source.id}"]`).count()).toBe(0);
    expect(await row.count()).toBe(1);
    expect((await appRequest(relay, path)).body).toEqual(current);
    await savedPage.close();
    await relay.close();
    await page.close();
  }, 90_000);

  it("#846 clears only a successfully submitted Stash note across panel dismissal", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Delayed Stash note");
      const seeded = editableDocumentFixture(projectId, "alpha beta gamma");
      await saveDocumentFixture(page, projectId, seeded.document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor();
      const toggle = page.getByRole("button", { name: "Stash", exact: true });
      const close = page.getByRole("button", { name: "Close Stash", exact: true });
      const input = page.locator("#stash-note");
      const add = page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true });
      const status = page.locator("[data-stash-status]");
      const savedNotes = page.locator(".stash-entry-text");
      const documentPath = `/authoring/projects/${projectId}/document`;
      async function delayAdd(text: string, beforeRelease: () => Promise<void>): Promise<void> {
        let release!: () => void;
        let intercepted = false;
        const hold = new Promise<void>((resolve) => { release = resolve; });
        await page.route("**/authoring/command", async (route) => {
          intercepted = true;
          await hold;
          await route.continue();
        }, { times: 1 });
        let save: ReturnType<Page["waitForResponse"]>;
        try {
          await input.fill(text);
          await add.click();
          await expect.poll(() => intercepted).toBe(true);
          await beforeRelease();
          // Wait for persistence before reading the saved document.
          save = page.waitForResponse((response) =>
            response.url() === origin + documentPath && response.request().method() === "PUT", { timeout: 12_000 });
        } finally { release(); }
        expect((await save).status()).toBe(200);
        const response = await appRequest(page, documentPath);
        expect(response.status).toBe(200);
        const saved = response.body as SavedDocument;
        expect((saved.document.stash ?? []).flatMap((bundle) => bundle.rows)
          .filter((row) => row.type === "narration").map((row) => row.text)).toContain(text);
      }

      await toggle.click();
      await delayAdd("Submitted while closing", async () => { await close.click(); });
      await toggle.click();
      await expect.poll(() => savedNotes.allTextContents()).toContain("Submitted while closing");
      await expect.poll(() => input.inputValue()).toBe("");
      expect(await status.textContent()).toBe("");

      await delayAdd("Submitted before reopening", async () => {
        await close.click();
        await toggle.click();
        await input.fill("New unsent text");
      });
      await expect.poll(() => savedNotes.allTextContents()).toContain("Submitted before reopening");
      expect(await input.inputValue()).toBe("New unsent text");
      expect(await status.textContent()).toBe("");
    } finally { await page.close(); }
  }, 60_000);

  it("#846 Stash draft completion respects failure, reset, project ownership and transient UI", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const markup = readFileSync(new URL("../browser/index.html", import.meta.url), "utf8")
      .match(/<aside id="stash-panel"[\s\S]*?<\/aside>/u)?.[0];
    if (!markup) throw new Error("Missing Stash panel markup");
    try {
      await page.route("**/stash-note-draft-fixture", (route) => route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><button id="open-stash">Stash</button><div id="script"></div>${markup}
          <script type="module">
            import { mountStashPanel } from "/stash-panel.js";
            let model = { projectId: "first-project", id: "first-document", activeDraft: { blocks: [] } };
            let settle;
            const panel = mountStashPanel({
              root: document.getElementById("stash-panel"),
              script: document.getElementById("script"),
              getDocument: () => model, onOpen: () => {},
              actions: {
                view: () => [{ id: null, title: "Unsectioned", entries: [] }],
                addNote: () => new Promise(resolve => { settle = resolve; }),
              },
            });
            window.__stashNoteDraftFixture = {
              async resolve(ok) {
                if (!settle) throw new Error("No pending add");
                const resolve = settle;
                settle = undefined;
                resolve(ok);
                await Promise.resolve();
              },
              reset(projectId, documentId) {
                panel.close(false, true);
                model = { ...model, projectId, id: documentId };
                panel.open();
              },
              changeOwner(projectId, documentId) {
                model = { ...model, projectId, id: documentId };
              },
            };
            panel.open();
          </script>`,
      }));
      await page.goto(`${origin}/stash-note-draft-fixture`);
      const input = page.locator("#stash-note");
      const toggle = page.locator("#open-stash");
      const close = page.getByRole("button", { name: "Close Stash", exact: true });
      const add = page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true });
      const status = page.locator("[data-stash-status]");
      const submit = async (text: string) => { await input.fill(text); await add.click(); };
      const resolve = (ok: boolean) => page.evaluate((value) => {
        const fixture = (window as unknown as { __stashNoteDraftFixture: { resolve(ok: boolean): Promise<void> } }).__stashNoteDraftFixture;
        return fixture.resolve(value);
      }, ok);
      const changeProject = (reset: boolean, projectId: string, documentId: string) =>
        page.evaluate(({ reset, projectId, documentId }) => {
          const fixture = (window as unknown as { __stashNoteDraftFixture: {
            reset(projectId: string, documentId: string): void;
            changeOwner(projectId: string, documentId: string): void;
          } }).__stashNoteDraftFixture;
          if (reset) fixture.reset(projectId, documentId);
          else fixture.changeOwner(projectId, documentId);
        }, { reset, projectId, documentId });

      await submit("Same draft");
      await close.click();
      await toggle.click();
      await input.focus();
      await resolve(true);
      expect(await input.inputValue()).toBe("");
      expect(await input.evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
      expect(await status.textContent()).toBe("");

      await submit("Retry me");
      await close.click();
      await resolve(false);
      await toggle.click();
      expect(await input.inputValue()).toBe("Retry me");
      expect(await status.textContent()).toBe("");
      await add.click();
      await resolve(false);
      expect(await input.inputValue()).toBe("Retry me");
      expect(await status.textContent()).toContain("Note was not saved");

      await submit("Identical text");
      await changeProject(true, "second-project", "second-document");
      await input.fill("Identical text");
      await resolve(true);
      expect(await input.inputValue()).toBe("Identical text");
      expect(await status.textContent()).toBe("");

      // Even reopening/resetting the very same document invalidates the draft.
      await add.click();
      await changeProject(true, "second-project", "second-document");
      await input.fill("Identical text");
      await resolve(true);
      expect(await input.inputValue()).toBe("Identical text");

      // A project identity may change before the panel receives its reset.
      await add.click();
      await close.click();
      await changeProject(false, "third-project", "third-document");
      await toggle.click();
      await resolve(true);
      expect(await input.inputValue()).toBe("Identical text");
      expect(await status.textContent()).toBe("");

      await add.click();
      await resolve(true);
      expect(await input.inputValue()).toBe("");
      expect(await status.textContent()).toBe("Note added.");
    } finally { await page.close(); }
  }, 60_000);

  it("#674 opens saved Stash, adds a sectioned note, stashes words, reloads, drops at an interior gap and undoes", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Saved Stash browser proof");
    const document = prompterBrowserFixture(documentFixture(projectId).document);
    const row = document.activeDraft.blocks.find((block) => block.type === "narration");
    if (!row || row.type !== "narration") throw new Error("Missing synthetic narration");
    row.text = "alpha beta gamma delta echo";
    row.tokens = narrationWords(row.text);
    const sectionId = randomUUID();
    const sectioned = applyRowEditV2(document, document.rowEditRevision ?? 0, {
      kind: "create_stash_section", sectionId, title: "Ideas",
    });
    expect(sectioned.ok).toBe(true);
    await saveDocumentFixture(page, projectId, sectioned.document);
    const load = async () => {
      const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
      expect(response.status).toBe(200);
      return (response.body as SavedDocument).document;
    };
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${row.id}"] [data-narration-editor]`);
    await editor.waitFor();
    await page.getByRole("button", { name: "Stash", exact: true }).click();
    await page.locator("#stash-section").selectOption(sectionId);
    await page.locator("#stash-note").fill("[cold open] now");
    await page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true }).click();
    const ideas = page.locator(`[data-stash-section="${sectionId}"]`);
    await expect.poll(() => ideas.locator(".stash-entry-text").allTextContents()).toEqual(["[cold open] now"]);
    await expect.poll(async () => (await load()).stashOutline?.filter((entry) => entry.sectionId === sectionId).length).toBe(1);
    await selectText(editor, 6, 16);
    await page.getByRole("button", { name: "Stash words", exact: true }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, row.id))?.text).toBe("alpha delta echo");
    const unsectioned = page.locator('[data-stash-section=""]');
    await expect.poll(() => unsectioned.locator(".stash-entry-text").allTextContents()).toContain("beta gamma");
    const before = await load();
    const remaining = before.activeDraft.blocks.find((item) => item.id === row.id);
    if (remaining?.type !== "narration") throw new Error("Missing source");
    expect(remaining.tokens.map((token) => token.id)).toEqual([row.tokens[0]!.id, row.tokens[3]!.id, row.tokens[4]!.id]);
    const savedNote = before.stashOutline?.find((entry) => entry.sectionId === sectionId);
    if (!savedNote) throw new Error("Saved note missing");
    const original = before.stash?.flatMap((bundle) => bundle.rows).find((item) => item.id === savedNote.rowId);
    expect(original).toMatchObject({ text: "[cold open] now", stashChecklist: { completed: false } });
    await page.reload();
    await editor.waitFor();
    await page.getByRole("button", { name: "Stash", exact: true }).click();
    await expect.poll(() => ideas.locator(".stash-entry-text").allTextContents()).toEqual(["[cold open] now"]);
    await expect.poll(() => unsectioned.locator(".stash-entry-text").allTextContents()).toContain("beta gamma");
    const note = page.locator(`[data-stash-row-id="${savedNote.rowId}"]`);
    // Native browser drag to the beginning of the third spoken word (not the first available gap).
    const position = await editor.evaluate((element) => {
      const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let offset = 12;
      let node;
      while ((node = walker.nextNode())) {
        const text = node as Text;
        if (offset < text.length) {
          const range = element.ownerDocument.createRange();
          range.setStart(text, offset);
          range.collapse(true);
          const rect = range.getBoundingClientRect();
          const bounds = element.getBoundingClientRect();
          return { x: rect.x - bounds.x + 1, y: rect.y - bounds.y + rect.height / 2 };
        }
        offset -= text.length;
      }
      throw new Error("Missing exact drop point");
    });
    await note.dragTo(editor, { targetPosition: position });
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, row.id))?.text).toBe("alpha delta [cold open] now echo");
    const inserted = await load();
    const retained = inserted.stash?.flatMap((bundle) => bundle.rows).find((item) => item.id === savedNote.rowId);
    expect(retained).toMatchObject({ id: original?.id, text: "[cold open] now", stashChecklist: { completed: true } });
    if (retained?.type !== "narration" || original?.type !== "narration") throw new Error("Missing retained note");
    expect(retained.tokens).toEqual(original.tokens);
    await expect.poll(() => note.getByRole("checkbox", { name: /^Mark incomplete/u }).isChecked()).toBe(true);
    await page.getByRole("button", { name: "Undo Insert Stash note", exact: true }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, row.id))?.text).toBe("alpha delta echo");
    await expect.poll(async () => (await load()).stash).toEqual(before.stash);
    await page.reload();
    await editor.waitFor();
    await page.getByRole("button", { name: "Stash", exact: true }).click();
    await expect.poll(() => note.getByRole("checkbox", { name: /^Mark complete:/u }).isChecked()).toBe(false);
    // A destination selected before a later edit must not silently land at a new point.
    await note.getByRole("button", { name: /Place note/ }).click();
    await page.locator("#stash-destination").selectOption("1");
    await editor.focus();
    await editor.press("End");
    await editor.press("!");
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, row.id))?.text).toBe("alpha delta echo!");
    const changed = await load();
    await page.getByRole("button", { name: "Insert note", exact: true }).click();
    await expect.poll(() => page.locator("[data-stash-status]").textContent()).toContain("changed");
    expect(await load()).toEqual(changed);
    await page.getByRole("button", { name: /^Undo / }).click();
    await expect.poll(async () => (await load()).activeDraft.blocks).toEqual(before.activeDraft.blocks);
    await page.reload();
    await editor.waitFor();
    await page.getByRole("button", { name: "Stash", exact: true }).click();
    // Keyboard-accessible exact destination fallback works without a pointer drag.
    await note.getByRole("button", { name: /Place note/ }).click();
    await page.locator("#stash-destination").selectOption("0");
    await page.getByRole("button", { name: "Insert note", exact: true }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, row.id))?.text).toBe("alpha [cold open] now delta echo");
    await page.getByRole("button", { name: "Undo Insert Stash note", exact: true }).click();
    await expect.poll(async () => (await load()).stash).toEqual(before.stash);
    // A denied host command must not save or make Undo.
    await note.getByRole("button", { name: /Place note/ }).click();
    await page.route("**/authoring/command", (route) => route.fulfill({
      status: 403, contentType: "application/json", body: JSON.stringify({ ok: false, diagnostics: [{ message: "Denied" }] }),
    }));
    await page.getByRole("button", { name: "Insert note", exact: true }).click();
    await expect.poll(() => page.locator("[data-stash-status]").textContent()).toContain("not inserted");
    expect(await load()).toEqual(before);
    expect(await page.getByRole("button", { name: "Undo", exact: true }).isDisabled()).toBe(true);
    await page.close();
  }, 60_000);

  it("authors the pinned EV24 Lower Third from selected words and revises its saved fields", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    const projectId = await createProject(page, origin, "EV24 Lower Third browser proof");
    const seeded = editableDocumentFixture(projectId, "Nemo sang The Code");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await selectText(editor, 0, 18);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Graphic…" }).click();
    const dialog = page.getByRole("dialog", { name: "Place graphic" });
    await dialog.waitFor({ state: "visible", timeout: 5_000 });
    await dialog.getByLabel("Graphic template").selectOption("ev24-lower-third");
    await dialog.getByRole("button", { name: "Place" }).click();
    await expect.poll(() => dialog.getByText("Choose a Country.").isVisible()).toBe(true);
    await dialog.getByLabel("Country", { exact: true }).selectOption("switzerland");
    await dialog.getByRole("button", { name: "Place" }).click();
    await expect.poll(() => dialog.getByText("Enter a positive whole Year.").isVisible()).toBe(true);
    await dialog.getByLabel("Year", { exact: true }).fill("2024");
    await dialog.getByLabel("Bottom Line", { exact: true }).fill("Nemo");
    expect(await dialog.getByRole("option", { name: "Custom badge — unavailable" }).isDisabled()).toBe(true);
    await dialog.getByRole("button", { name: "Place" }).click();
    const saved = () => narrationRowFromApi(page, projectId, seeded.rowId);
    await expect.poll(async () => (await saved())?.overlayEvents[0]?.lowerThird?.values).toEqual({
      country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null,
    });
    const before = (await saved())!.overlayEvents[0]!;
    await page.reload();
    const card = page.locator(".visual-card").filter({ hasText: "EV24 Lower Third" });
    await expect.poll(() => card.getByText("The Code (automatic)", { exact: false }).isVisible()).toBe(true);
    await card.getByText("Edit graphic fields").click();
    await card.getByLabel("Country", { exact: true }).selectOption("otis");
    await expect.poll(() => card.getByLabel("Year", { exact: true }).isVisible()).toBe(false);
    await card.getByRole("button", { name: "Save fields" }).click();
    await expect.poll(async () => (await saved())?.overlayEvents[0]?.version).toBe(before.version + 1);
    const after = (await saved())!.overlayEvents[0]!;
    expect(after.id).toBe(before.id);
    expect(after.lowerThird?.templateRevision).toBe(before.lowerThird?.templateRevision);
    expect(after.lowerThird?.values).toEqual({
      country: "otis", topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null,
    });
    await selectText(editor, 0, 4);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Graphics", exact: true }).click();
    await page.getByRole("button", { name: "Place on selected words" }).click();
    await dialog.getByLabel("Country", { exact: true }).selectOption("otis");
    await dialog.getByRole("button", { name: "Place" }).click();
    await expect.poll(async () => (await saved())?.overlayEvents.length).toBe(2);
    expect((await saved())?.overlayEvents[1]?.lowerThird?.templateRevision).toBe(before.lowerThird?.templateRevision);
    await page.close();
  }, 30_000);

  it("#1888 checks narration and typed Lower Third lines in the classic editor, each with its own Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    const projectId = await createProject(page, origin, "Spell check browser proof");
    const seeded = editableDocumentFixture(projectId, "The harbr sang The Code");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    const flags = (words: string[]) => expect.poll(() => page.evaluate(() =>
      [...CSS.highlights.get("vera-spelling") ?? []].map(range => (range as Range).toString())), { timeout: 10_000 }).toEqual(words);
    // The check follows typing or Undo once it has been idle.
    const flagged = (word: string) => expect.poll(() => page.evaluate(() =>
      [...CSS.highlights.get("vera-spelling") ?? []].map(String)), { timeout: 10_000 }).toContain(word);
    const choose = async (from: string, to: string) => {
      await flagged(from);
      const at = await page.evaluate(from => {
        const range = [...CSS.highlights.get("vera-spelling")!].find(range => (range as Range).toString() === from) as Range;
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }, from);
      await page.mouse.click(at.x, at.y, { button: "right" });
      const choice = page.getByRole("menu", { name: "Spelling suggestions" }).getByRole("menuitem", { name: to, exact: true });
      await choice.waitFor();
      // Nobody picks at once: no redraw or later check may take the menu away meanwhile.
      await page.waitForTimeout(800);
      await choice.click({ timeout: 1_000 });
    };
    const savedText = async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text;
    // Typed just now, so the row still has a redraw waiting.
    await placeCaret(editor, 23);
    await page.keyboard.type(" todayy ok");
    await choose("todayy", "today");
    await expect.poll(savedText).toBe("The harbr sang The Code today ok");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(savedText).toBe("The harbr sang The Code");
    await flags(["harbr"]);
    expect(await editor.getAttribute("spellcheck")).toBe("false");
    await choose("harbr", "harbor");
    await expect.poll(savedText).toBe("The harbor sang The Code");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(savedText).toBe("The harbr sang The Code");
    await flags(["harbr"]);

    await selectText(editor, 0, 23);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Graphic…" }).click();
    const dialog = page.getByRole("dialog", { name: "Place graphic" });
    await dialog.getByLabel("Graphic template").selectOption("ev24-lower-third");
    await dialog.getByLabel("Country", { exact: true }).selectOption("otis");
    const line = dialog.getByLabel("Bottom Line", { exact: true });
    await line.click();
    await page.keyboard.type("A quiett night");
    await flagged("quiett");
    if (process.env.VERA_SPELLCHECK_SHOTS) await page.screenshot({ path: join(process.env.VERA_SPELLCHECK_SHOTS, "4-classic-lower-third.png") });
    await choose("quiett", "quiet");
    expect(await line.inputValue()).toBe("A quiet night");
    await page.keyboard.press("ControlOrMeta+z");
    expect(await line.inputValue()).toBe("A quiett night");
    await choose("quiett", "quiet");
    await dialog.getByRole("button", { name: "Place" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.overlayEvents[0]?.lowerThird?.values.bottomLineOverride).toBe("A quiet night");

    // On a card in the script, at a larger writing size, the underline still sits under its letters.
    await page.evaluate(() => { document.documentElement.style.setProperty("--authoring-zoom", "1.5"); });
    const card = page.locator(".visual-card").filter({ hasText: "EV24 Lower Third" });
    await card.getByText("Edit graphic fields").click();
    const cardLine = card.getByLabel("Bottom Line", { exact: true });
    await cardLine.fill("A quiett night");
    await flagged("quiett");
    const [drawn, letters] = await cardLine.evaluate(input => {
      const style = getComputedStyle(input), probe = document.createElement("span");
      probe.textContent = "quiett";
      Object.assign(probe.style, { font: style.font, letterSpacing: style.letterSpacing, position: "absolute", whiteSpace: "pre" });
      input.parentElement!.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      const range = [...CSS.highlights.get("vera-spelling")!].find(range => (range as Range).toString() === "quiett") as Range;
      return [range.getBoundingClientRect().width, width];
    });
    expect(Math.abs(drawn - letters)).toBeLessThan(1);
    await page.close();
  }, 45_000);

  it("inserts selected-word and exact-gap Research footage through one Undo/save queue and survives reload", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Research insertion browser proof");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta echo foxtrot");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor({ state: "visible" });
    const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
    if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing narration row");
    const picker = { researchProjectId: loggedClip.projectId, clipId: loggedClip.id, clipVersion: loggedClip.version };
    expect(await page.evaluate(() => window.__veraVisualTest?.researchCatalogGet())).toMatchObject({
      projects: [{ id: loggedClip.projectId }],
    });
    const selected = await page.evaluate(async ({ picker: clip, rowId, startTokenId, rowVersion, sequenceVersion }) =>
      await window.__veraVisualTest!.queueResearchClipInsert({ ...clip, placement: {
        kind: "selected_words", rowId, expectedRowVersion: rowVersion,
        expectedSequenceVersion: sequenceVersion, startTokenId, endTokenId: startTokenId,
      } }), {
      picker, rowId: row.id, startTokenId: row.tokens[0]!.id,
      rowVersion: row.version, sequenceVersion: row.primaryVisualSequence.version,
    });
    expect(selected).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add footage"]);
    await expect.poll(async () => {
      const next = await narrationRowFromApi(page, projectId, row.id);
      return next?.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchClip?.clipId === loggedClip.id);
    }).toBe(true);
    await page.getByRole("button", { name: "Undo Add footage" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, row.id))?.primaryVisualSequence)
      .toEqual(row.primaryVisualSequence);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    const blockIndex = seeded.document.activeDraft.blocks.findIndex((item) => item.id === row.id);
    const before = seeded.document.activeDraft.blocks[blockIndex + 1];
    const gap = { sectionId: null, afterRowId: row.id, beforeRowId: before?.id ?? null };
    const inserted = await page.evaluate(async ({ clip, destination }) =>
      await window.__veraVisualTest!.queueResearchClipInsert({ ...clip, placement: { kind: "gap", destination } }),
    { clip: picker, destination: gap });
    expect(inserted).toBe(true);
    await expect.poll(async () => {
      const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
      const blocks = (response.body as SavedDocument).document.activeDraft.blocks;
      return blocks.filter((item) => item.type === "visual_only" && item.researchClip?.clipId === loggedClip.id).length;
    }).toBe(1);
    await page.reload();
    await expect.poll(() => page.locator('[data-row-kind="visual_only"] .visual-card').count()).toBeGreaterThan(0);
    const persisted = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect((persisted.body as SavedDocument).document.activeDraft.blocks.some((block) =>
      block.type === "visual_only" && block.researchClip?.clipId === loggedClip.id)).toBe(true);
    await page.close();
  });

  it("#83 configured media binds ordinary placements and plays exact generated frames", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const originalCatalog = researchClips;
    researchClips = [{ ...loggedClip, selection: { ...loggedClip.selection,
      exportStartMs: 500, exportEndMs: 834, transcriptStartMs: 542, transcriptEndMs: 792 } }];
    try {
      const projectId = await createProject(page, origin, "Generated cut binding proof");
      const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta echo foxtrot");
      await saveDocumentFixture(page, projectId, seeded.document);
      await exposeVisualTestApi(page);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor();
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => (await appRequest(page, path)).body as SavedDocument;
      const status = (action: string, occurrenceId: string, basis: SavedDocument) =>
        appRequest(page, "/authoring/research-media", "POST", {
          timelineProjectId: projectId, ...(occurrenceId === rootId ? { clipRowId: occurrenceId } : { payloadId: occurrenceId }),
          action, expectedRevision: basis.revision, expectedDigest: basis.digest,
          expectedRowEditRevision: basis.document.rowEditRevision ?? 0,
        });
      const loadOwners = async () => {
        const head = await read();
        const root = head.document.activeDraft.blocks.find(item =>
          item.type === "visual_only" && item.researchClip?.clipId === loggedClip.id);
        const narration = head.document.activeDraft.blocks.find(item => item.id === seeded.rowId);
        const candidate = narration?.type === "narration" ? narration.primaryVisualSequence?.slots.find(item =>
          item.kind === "content" && item.payload.kind === "visual" && item.payload.researchClip?.clipId === loggedClip.id) : undefined;
        const slot = candidate?.kind === "content" ? candidate : undefined;
        return {
          head,
          root: root?.type === "visual_only" ? root : undefined,
          slot: slot?.payload.kind === "visual" ? slot.payload : undefined,
          placementId: slot?.id,
          anchor: slot?.boundaryBefore,
        };
      };
      const row = seeded.document.activeDraft.blocks.find(item => item.id === seeded.rowId);
      if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("Missing seeded narration");
      const picker = { researchProjectId: loggedClip.projectId, clipId: loggedClip.id, clipVersion: loggedClip.version };
      const token = row.tokens[1]!.id;
      const insert = (placement: unknown) => page.evaluate(({ picker, placement }) =>
        window.__veraVisualTest!.queueResearchClipInsert({ ...picker, placement }), { picker, placement });
      expect(await insert({ kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
        expectedSequenceVersion: row.primaryVisualSequence.version, startTokenId: token, endTokenId: token })).toBe(true);
      await expect.poll(async () => !!(await loadOwners()).slot).toBe(true);
      const next = seeded.document.activeDraft.blocks[seeded.document.activeDraft.blocks.indexOf(row) + 1];
      expect(await insert({ kind: "gap", destination: { sectionId: null, afterRowId: row.id,
        beforeRowId: next?.id ?? null } })).toBe(true);
      await expect.poll(async () => !!(await loadOwners()).root).toBe(true);
      const initial = await loadOwners();
      expect(initial.root?.frameBinding).toBeUndefined();
      expect(initial.slot?.frameBinding).toBeUndefined();
      const rootId = initial.root!.id;
      const slotId = initial.slot!.payloadId;
      const selection = transcriptResearchClipV2(initial.root!.researchClip)!.loggedSelection;
      const transcriptVersionId = randomUUID();
      const transcriptClock = {
        schemaVersion: 1 as const, transcriptVersionId,
        trackId: selection.trackId, trackVersion: selection.transcriptVersion,
        trackContentSha256: "a".repeat(64), alignmentFingerprint: "b".repeat(64),
        alignmentAudioSha256: `sha256:${"c".repeat(64)}`,
        firstFrame: { numerator: 12004, denominator: 24000 },
        frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8,
      };

      const python = process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python");
      const media = await makeResearchBindingProofMedia(
        directory, transcriptResearchClipV2(initial.root!.researchClip)!, rootId, initial.root!.payload.payloadId, transcriptClock,
      );
      const mediaRoot = await realpath(directory);
      const exportRoot = join(mediaRoot, "exports");
      researchMedia = { projectId, mediaRoot, exportRoot, python, cwd: REPOSITORY_ROOT };
      await restartHostAndDatabase();
      expect((await status("bind", rootId, initial.head)).status).toBe(404);
      const cutParent = join(mediaRoot, "Research Clips", loggedClip.id, String(loggedClip.version));
      await mkdir(exportRoot);
      const exported = join(exportRoot, loggedClip.id);
      await cp(dirname(media.path), exported, { recursive: true });
      const panel = page.locator("#occurrence-footage");
      const rootCard = page.locator(`[data-row-id="${rootId}"] [data-inspect-footage]`);
      await rootCard.click();
      await panel.getByRole("button", { name: "Bind verified footage" }).click();
      await expect.poll(async () => (await loadOwners()).root?.frameBinding?.loggedEndFrame).toBe(8);
      expect((await status("bind", slotId, initial.head)).status).toBe(409);
      const latest = await read();
      researchVisible = false;
      try {
        expect((await status("bind", slotId, latest)).status).toBe(403);
      } finally {
        researchVisible = true;
      }
      await page.locator(`[data-footage-placement="${initial.placementId}"] [data-inspect-footage]`).click();
      const bindingResponse = page.waitForResponse(response => {
        if (!response.url().endsWith("/authoring/research-media")) return false;
        const request = response.request().postDataJSON() as { action?: string } | null;
        return request?.action === "bind";
      });
      await panel.getByRole("button", { name: "Bind verified footage" }).click();
      const bindingResult = await bindingResponse;
      expect(bindingResult.ok(), await bindingResult.text()).toBe(true);
      await expect.poll(async () => (await loadOwners()).slot?.frameBinding?.loggedEndFrame).toBe(8);
      await page.reload();
      await page.locator(`[data-row-id="${rootId}"]`).waitFor();
      const bound = await loadOwners();
      expect(bound.root!.frameBinding).toMatchObject({ loggedStartFrame: 0, loggedEndFrame: 8 });
      expect(bound.slot!.frameBinding).toEqual(bound.root!.frameBinding);
      expect(bound.anchor).toEqual(initial.anchor);
      expect(bound.root!.researchClip).toEqual(initial.root!.researchClip);
      expect(bound.slot!.researchClip).toEqual(initial.slot!.researchClip);
      expect(bound.slot!.selectedSourceRange).toEqual({ startFrame: 0, durationFrames: 8 });

      await rootCard.click();
      const play = panel.locator("[data-occurrence-play]");
      const toggle = panel.locator("[data-occurrence-toggle]");
      const waitForPlayback = () => expect.poll(async () => ({
        ready: await play.isEnabled(),
        status: await panel.locator("[data-occurrence-player-status]").textContent(),
      }), { timeout: 45_000 }).toEqual({ ready: true, status: "" });
      await waitForPlayback();
      expect(await panel.locator("video").count()).toBe(0);
      await toggle.click();
      expect(await panel.locator("[data-occurrence-timing]").textContent()).toContain("full transcript");
      const scrub = panel.locator("[data-occurrence-scrub]");
      const scrubTo = (frame: number) => scrub.evaluate((element, frame) => {
        (element as HTMLInputElement).value = String(frame);
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }, frame);
      const assertFrame = async (expected: number) => {
        await expect.poll(async () => ({
          frame: await panel.locator("[data-occurrence-playhead]").textContent(),
          status: await panel.locator("[data-occurrence-player-status]").textContent(),
        }), { timeout: 45_000 }).toEqual({ frame: `Frame ${expected}`, status: "" });
        const actual = await panel.locator("img").evaluate(image => {
          const canvas = document.createElement("canvas");
          const context = canvas.getContext("2d")!;
          context.drawImage(image as HTMLImageElement, 0, 0);
          return [4, 12, 20].reduce((value, x, bit) =>
            value + (context.getImageData(x, 4, 1, 1).data[0]! > 128 ? 1 << bit : 0), 0);
        });
        expect(actual).toBe(expected);
      };
      await scrubTo(2);
      await assertFrame(2);
      await panel.getByRole("button", { name: "Next source frame" }).click();
      await assertFrame(3);
      await panel.getByRole("button", { name: "Previous source frame" }).click();
      await assertFrame(2);
      await toggle.press("i");
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 6 });
      await waitForPlayback();
      await scrubTo(5);
      await assertFrame(5);
      await panel.getByRole("button", { name: "Set out (O)" }).click();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 3 });
      await page.getByRole("button", { name: "Undo Trim footage" }).click();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 6 });
      await waitForPlayback();
      await scrubTo(5);
      await assertFrame(5);
      await toggle.press("o");
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 3 });
      await waitForPlayback();
      await panel.getByRole("button", { name: "Clear out" }).click();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 6 });
      await page.getByRole("button", { name: "Undo Trim footage" }).click();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 3 });
      await toggle.press("Escape");
      expect(await panel.isHidden()).toBe(true);
      expect(await rootCard.evaluate(node => document.activeElement === node)).toBe(true);
      await page.reload();
      await page.locator(`[data-row-id="${rootId}"]`).waitFor();
      const refined = await loadOwners();
      expect(refined.slot).toEqual(bound.slot);
      expect(refined.root!.visualOnlyTiming.selectedSourceRange).toEqual({ startFrame: 2, durationFrames: 3 });
      expect((await status("bind", rootId, refined.head)).status).toBe(200);
      expect((await read()).revision).toBe(refined.head.revision);
      const descriptor = await media.rebind(refined.root!);
      expect(descriptor.sourceSnapshot.contentHash).toBe(media.digest);
      expect(descriptor).toMatchObject({
        owner: { kind: "visual_only_block", blockId: rootId },
        occurrenceSourceInFrame: 2, selectedSourceRange: { startFrame: 2, endFrame: 5 },
      });
      const dependencyTemplate = JSON.parse(await readFile(new URL(
        "../../../tests/data/authoring_v2/compiler-dependencies-v2.json", import.meta.url,
      ), "utf8")) as CompilerDependenciesV2;
      const standaloneDocument = {
        ...refined.head.document,
        activeDraft: { blocks: [refined.root!], supportingItems: [] },
      };
      const needs = resolveMediaRequirementsV2(standaloneDocument, {
        timing: [], defaults: dependencyTemplate.authoringDefaults,
        sourceDescriptors: [descriptor], frameRate: descriptor.logicalSourceBounds.frameRate,
      });
      expect(needs.ok, JSON.stringify(needs)).toBe(true);
      if (!needs.ok) throw new Error("Compiler rejected the measured media descriptor");
      expect(needs.requirements.map(item => item.requiredSourceRange)).toEqual([{ startFrame: 2, endFrame: 5 }]);
      await rootCard.click();
      await waitForPlayback();
      // Plays the saved/logged range once and reports every picture Chromium presented, plus
      // whether the host itself dropped or skipped frames (a late decoder on a loaded Mac does
      // that, independently of the media). A dropped frame says nothing about the generated
      // frames, so a run with host drops is replayed; a run without drops must be exact.
      const playOnce = async (): Promise<{ frames: number[]; hostDrops: number; mediaFrames: number[] }> => {
        const video = panel.locator("video");
        await panel.locator("[data-occurrence-player-mount]").evaluate(mount => {
          const observer = new MutationObserver(() => {
            const video = mount.querySelector("video");
            if (!video) return;
            observer.disconnect();
            // Keep the slow test clock across media initialization as well as
            // playback; setting playbackRate alone can be reset on load.
            video.defaultPlaybackRate = 0.0625;
            video.playbackRate = video.defaultPlaybackRate;
            const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
            const frames: number[] = [];
            const mediaFrames: number[] = [];
            let lastPresented = 0;
            let skipped = 0;
            const sample = (_now?: number, metadata?: VideoFrameCallbackMetadata) => {
              if (metadata) {
                if (lastPresented && metadata.presentedFrames - lastPresented > 1) skipped++;
                lastPresented = metadata.presentedFrames;
                // presentedFrames counts compositor submissions, not all
                // source timestamps. A skipped source picture can leave that
                // counter consecutive (and droppedVideoFrames at zero).
                const mediaFrame = Math.round(metadata.mediaTime * 24000 / 1001);
                if (mediaFrame > (mediaFrames.at(-1) ?? -1) + 1) skipped++;
                mediaFrames.push(mediaFrame);
              }
              context.drawImage(video, 0, 0);
              const frame = [4, 12, 20].reduce((value, x, bit) =>
                value + (context.getImageData(x, 4, 1, 1).data[0]! > 128 ? 1 << bit : 0), 0);
              if (frames.at(-1) !== frame) frames.push(frame);
              if (!video.ended) video.requestVideoFrameCallback(sample);
            };
            video.requestVideoFrameCallback(sample);
            video.addEventListener("ended", () => {
              sample();
              const dropped = video.getVideoPlaybackQuality().droppedVideoFrames;
              video.dataset.frames = JSON.stringify({ frames, hostDrops: dropped + skipped, mediaFrames });
            }, { once: true });
          });
          observer.observe(mount, { childList: true });
        });
        await play.click();
        await expect.poll(async () => ({
          captured: Boolean(await video.getAttribute("data-frames", { timeout: 1500 }).catch(() => null)),
          status: await panel.locator("[data-occurrence-player-status]").textContent(),
        }), { timeout: 45_000 }).toEqual({ captured: true, status: "Playback finished." });
        return JSON.parse((await video.getAttribute("data-frames"))!) as { frames: number[]; hostDrops: number; mediaFrames: number[] };
      };
      const expectPlayedFrames = async (expected: number[]) => {
        const attempts: Awaited<ReturnType<typeof playOnce>>[] = [];
        for (let attempt = 0; attempt < 6; attempt++) {
          const last = await playOnce();
          attempts.push(last);
          if (JSON.stringify(last.frames) === JSON.stringify(expected)) break;
          // Replay only an independently observed missed presentation whose
          // pictures were in the expected order. Never retry wrong pictures,
          // reversals or a mismatch without evidence of a presentation gap.
          const indices = last.frames.map(frame => expected.indexOf(frame));
          if (last.hostDrops === 0 || !indices.every((index, position) =>
            index >= 0 && (position === 0 || index > indices[position - 1]!))) break;
        }
        expect(attempts.at(-1)?.frames, JSON.stringify(attempts)).toEqual(expected);
      };
      await expectPlayedFrames([2, 3, 4]);
      await toggle.click();
      expect(await panel.locator("video").count()).toBe(0);
      await expectPlayedFrames([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(await loadOwners()).toEqual(refined);
      const input = panel.locator("[data-occurrence-in]");
      await input.scrollIntoViewIfNeeded();
      const handle = (await input.boundingBox())!;
      await page.mouse.move(handle.x + 6 + (handle.width - 12) * 2 / 8, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width - 10, handle.y + handle.height / 2);
      expect(await input.inputValue()).not.toBe("2");
      await input.press("Escape");
      await page.mouse.up();
      expect(await input.inputValue()).toBe("2");
      expect(await loadOwners()).toEqual(refined);
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(viewport);
        await expect.poll(async () => {
          const bounds = await panel.boundingBox();
          return Boolean(bounds && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
        }).toBe(true);
        const bounds = (await panel.boundingBox())!;
        expect(bounds.width).toBe(viewport.width === 1280 ? 520 : 440);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
        if (process.env.VERA_DESIGN_EVIDENCE_DIR) {
          await panel.evaluate(node => { node.scrollTop = 0; });
          await page.screenshot({ path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, `timeline-${viewport.width}.png`) });
          await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
          await page.screenshot({ path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, `timeline-${viewport.width}-lower.png`) });
        }
      }
      const cached = join(cutParent, media.digest.slice("sha256:".length));
      transcriptWorkspace = {
        schemaVersion: 1, catalogState: "active_verified", transcriptVersionId,
        projectId: loggedClip.projectId, catalogVideoId: loggedClip.catalogVideoId,
        youtubeVideoId: loggedClip.video.youtubeVideoId,
        english: {
          track: { id: selection.trackId, version: selection.transcriptVersion,
            videoId: loggedClip.video.youtubeVideoId, contentSha256: transcriptClock.trackContentSha256,
            alignment: { fingerprint: transcriptClock.alignmentFingerprint, audio: {
              hash: transcriptClock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 16000,
            } } },
          segments: [
            { id: selection.firstSegmentId, trackId: selection.trackId, startMs: 542, endMs: 650, text: "Alpha beta" },
            { id: selection.lastSegmentId, trackId: selection.trackId, startMs: 650, endMs: 792, text: "Gamma delta final" },
          ],
          tokens: [
            ["Alpha", 550, 566], ["brief", 566, 581], ["beta", 587, 619], ["gamma", 630, 661],
            ["delta", 667, 698], ["final", 714, 740],
          ].map(([text, startMs, endMs], index) => ({
            id: randomUUID(), segmentId: index < 3 ? selection.firstSegmentId : selection.lastSegmentId,
            text, startMs, endMs, alignmentStatus: "acoustic",
          })),
        },
      };
      const timedDescribe = await status("describe", rootId, (await loadOwners()).head);
      expect(timedDescribe.body).toMatchObject({ transcriptTiming: { precision: "word" } });
      await page.reload();
      const rootExcerpt = page.locator(`[data-row-id="${rootId}"] .visual-card__source-transcript`);
      const siblingExcerpt = page.locator(`[data-footage-placement="${initial.placementId}"] .visual-card__source-transcript`);
      await rootExcerpt.scrollIntoViewIfNeeded();
      await expect.poll(() => rootExcerpt.textContent(), { timeout: 45_000 }).toBe("beta gamma delta");
      await siblingExcerpt.scrollIntoViewIfNeeded();
      await expect.poll(() => siblingExcerpt.textContent(), { timeout: 45_000 }).toBe("Alpha brief beta gamma delta final");
      await rootCard.click();
      const transcriptText = panel.locator("[data-occurrence-transcript]");
      await expect.poll(async () => (await transcriptText.textContent())?.trim()).toBe("beta gamma delta");
      await toggle.click();
      expect(await panel.locator("[data-occurrence-timing]").textContent())
        .toBe("Words on the same source frame share a trim boundary.");
      const wordIn = panel.getByRole("button", { name: "Transcript in bracket" });
      const wordOut = panel.getByRole("button", { name: "Transcript out bracket" });
      await wordIn.press("ArrowRight");
      await wordIn.press("Enter");
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 3, durationFrames: 2 });
      await page.getByRole("button", { name: "Undo Trim footage" }).click();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 3 });
      await wordOut.scrollIntoViewIfNeeded();
      const outBounds = (await wordOut.boundingBox())!;
      const finalWord = transcriptText.getByText("final", { exact: true });
      const finalBounds = (await finalWord.boundingBox())!;
      await page.mouse.move(outBounds.x + outBounds.width / 2, outBounds.y + outBounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(finalBounds.x + finalBounds.width / 2, finalBounds.y + finalBounds.height / 2);
      expect(await finalWord.getAttribute("data-occurrence-proposed-out")).toBe("");
      await page.mouse.up();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 4 });
      await waitForPlayback();
      await transcriptText.getByRole("button", { name: "delta", exact: true }).click();
      await assertFrame(4);
      expect(await panel.locator("[data-occurrence-playing-word]").textContent()).toBe("delta");
      if (process.env.VERA_DESIGN_EVIDENCE_DIR) {
        for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
          await page.setViewportSize(viewport);
          await transcriptText.scrollIntoViewIfNeeded();
          await page.screenshot({ path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, `timed-${viewport.width}.png`) });
        }
      }
      await page.getByRole("button", { name: "Undo Trim footage" }).click();
      await expect.poll(async () => (await loadOwners()).root?.visualOnlyTiming.selectedSourceRange)
        .toEqual({ startFrame: 2, durationFrames: 3 });
      expect((await loadOwners()).slot).toEqual(refined.slot);
      const afterWordTests = await loadOwners();
      const otherProject = await createProject(page, origin, "Preview teardown");
      await page.evaluate(id => window.__veraVisualTest!.openScript(id), otherProject);
      expect(await panel.isHidden()).toBe(true);
      expect(await panel.locator("video,img").count()).toBe(0);
      await page.evaluate(id => window.__veraVisualTest!.openScript(id), projectId);
      await rm(exported, { recursive: true });
      await rm(cached, { recursive: true });
      expect((await status("describe", rootId, afterWordTests.head)).status).toBe(404);
      await rootCard.click();
      await expect.poll(() => panel.locator("[data-occurrence-player-status]").textContent()).toContain("Verified media is missing");
      expect(await play.isDisabled()).toBe(true);
      expect(await loadOwners()).toEqual(afterWordTests);
    } finally {
      researchClips = originalCatalog;
      transcriptWorkspace = undefined;
      researchMedia = undefined;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 180_000);

  it("#1518 shares exact reversible trim consequences between mounted Footage and editor", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    const originalCatalog = researchClips;
    const clip = { ...loggedClip, selection: { ...loggedClip.selection,
      exportStartMs: 500, exportEndMs: 834, transcriptStartMs: 542, transcriptEndMs: 792 } };
    researchClips = [clip];
    try {
      const projectId = await createProject(page, origin, "Reversible presentation trim");
      const rowId = randomUUID(), payloadId = randomUUID();
      const candidate = { rowId, payloadId, orderKey: "clip-1", candidate: clip };
      const root = createResearchClipOccurrenceV2(candidate);
      const selection = root.researchClip!.loggedSelection;
      const transcriptVersionId = randomUUID();
      const clock = { schemaVersion: 1 as const, transcriptVersionId, trackId: selection.trackId,
        trackVersion: selection.transcriptVersion, trackContentSha256: "a".repeat(64), alignmentFingerprint: "b".repeat(64),
        alignmentAudioSha256: `sha256:${"c".repeat(64)}`, firstFrame: { numerator: 12004, denominator: 24000 },
        frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8 };
      const mediaRoot = await realpath(await mkdtemp(join(directory, "presentation-trim-")));
      const media = await makeResearchBindingProofMedia(mediaRoot, root.researchClip!, rowId, payloadId, clock,
        { numerator: 0, denominator: 1 });
      const exportRoot = join(mediaRoot, "exports");
      await mkdir(exportRoot);
      await cp(media.folder, join(exportRoot, clip.id), { recursive: true });
      researchMedia = { projectId, mediaRoot, exportRoot, python: media.python, cwd: REPOSITORY_ROOT };
      transcriptWorkspace = { schemaVersion: 1, catalogState: "active_verified", transcriptVersionId,
        projectId: clip.projectId, catalogVideoId: clip.catalogVideoId, youtubeVideoId: clip.video.youtubeVideoId,
        english: { track: { id: selection.trackId, version: selection.transcriptVersion, videoId: clip.video.youtubeVideoId,
          contentSha256: clock.trackContentSha256, alignment: { fingerprint: clock.alignmentFingerprint,
            audio: { hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 16000 } } },
        segments: [{ id: selection.firstSegmentId, trackId: selection.trackId, startMs: 542, endMs: 650, text: "Alpha brief beta" },
          { id: selection.lastSegmentId, trackId: selection.trackId, startMs: 650, endMs: 792, text: "Gamma delta final" }],
        tokens: [["Alpha", 550, 566], ["brief", 566, 581], ["beta", 587, 619], ["gamma", 630, 661],
          ["delta", 667, 698], ["final", 714, 740]].map(([text, startMs, endMs], index) => ({ id: randomUUID(),
          segmentId: index < 3 ? selection.firstSegmentId : selection.lastSegmentId, text, startMs, endMs, alignmentStatus: "acoustic" })) } };
      const { PNG } = createRequire(import.meta.url)("pngjs") as {
        PNG: { new(options: { width: number; height: number }): { data: Buffer }; sync: { write(png: { data: Buffer }): Buffer } };
      };
      const image = new PNG({ width: 128, height: 288 }); image.data.fill(255);
      const png = PNG.sync.write(image);
      const hash = "sha256:" + createHash("sha256").update(png).digest("hex");
      const pins = { capture: { captureId: randomUUID(), revisionId: randomUUID(), rasterDigest: hash },
        template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
      presentationFixture = { projectId, rowId, payloadId, pins, raster: { pin: pins.capture, png } };
      await restartHostAndDatabase();
      const sibling = createResearchClipOccurrenceV2({ rowId: randomUUID(), payloadId: randomUUID(), orderKey: "clip-2",
        candidate: clip });
      const doc = documentFixture(projectId).document;
      doc.activeDraft.blocks = [root, sibling];
      await saveDocumentFixture(page, projectId, doc);
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => (await appRequest(page, path)).body as SavedDocument;
      const row = (head: SavedDocument) => {
        const found = head.document.activeDraft.blocks.find(block => block.id === rowId);
        if (found?.type !== "visual_only") throw new Error("Missing saved occurrence");
        return found;
      };
      const basis = (head: SavedDocument) => ({ timelineProjectId: projectId, expectedRevision: head.revision,
        expectedDigest: head.digest, expectedRowEditRevision: head.document.rowEditRevision ?? 0 });
      for (const id of [rowId, sibling.id]) {
        const result = await appRequest(page, "/authoring/research-media", "POST", { ...basis(await read()), clipRowId: id, action: "bind" });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
      }
      const boundHead = await read();
      expect(row(boundHead).frameBinding).toEqual(media.binding);
      const sound = await appRequest(page, "/authoring/command", "POST", {
        document: boundHead.document, expectedRowEditRevision: boundHead.document.rowEditRevision ?? 0,
        command: { kind: "set_visual_only_clip_audio_policy", rowId, payloadId,
          expectedRowVersion: row(boundHead).version, expectedPolicy: row(boundHead).payload.audioPolicy, policy: "full" },
      });
      expect(sound.status, JSON.stringify(sound.body)).toBe(200);
      const preparedSound = sound.body as { ok: boolean; document: ScriptDocumentV2 };
      expect(preparedSound.ok, JSON.stringify(sound.body)).toBe(true);
      await saveDocumentFixture(page, projectId, preparedSound.document);
      const project = async (head: SavedDocument) => {
        const response = await appRequest(page, "/authoring/research-media", "POST", { ...basis(head), rowId, payloadId, action: "presentation" });
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return response.body as YouTubePresentationProjection;
      };
      const edit = async (change: import("@vera/contracts/authoring-v2").YouTubePresentationCommandV2["edit"]) => {
        const head = await read();
        const response = await appRequest(page, "/authoring/youtube-presentation", "POST", { ...basis(head), clientMutationId: randomUUID(),
          command: { kind: "edit_youtube_presentation", rowId, payloadId, expectedRowVersion: row(head).version,
            expectedSequenceVersion: null, expectedSlotVersion: null, edit: change } });
        expect(response.status, JSON.stringify(response.body)).toBe(200);
      };
      const projection = await project(await read());
      expect(projection.timing.status).toBe("word");
      if (projection.timing.status !== "word") throw new Error("Exact word clock required");
      const anchor = (ordinal: number) => {
        const hold = projection.timing.status === "word" ? projection.timing.sourceBasis.holds[ordinal]! : undefined;
        if (!hold) throw new Error("Missing matched word");
        return { ref: hold.ref, text: hold.text, ordinal };
      };
      const early = randomUUID(), late = randomUUID(), group = randomUUID(), box = randomUUID();
      await edit({ kind: "set_enabled", enabled: true });
      await edit({ kind: "set_authored", frames: [
        { id: early, first: anchor(0), last: anchor(1), crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" },
        { id: late, first: anchor(5), last: anchor(5), crop: { x: 0, y: 300, width: 640 }, outgoing: "cut" }],
      groups: [{ id: group, on: anchor(2), off: anchor(3), fadeInSeconds: .1, fadeOutSeconds: .1,
        boxes: [{ id: box, x: 50, y: 100, width: 80, height: 40 }, { id: randomUUID(), x: 200, y: 300, width: 80, height: 40 }] }] });
      const authored = row(await read()).payload.youtubePresentation;
      const savedSibling = (await read()).document.activeDraft.blocks.find(block => block.id === sibling.id);
      const card = page.locator(`[data-z31-footage][data-z31-row="${rowId}"]`);
      const panel = page.locator("[data-next-occurrence-footage]");
      const preview = panel.locator("[data-youtube-trim-preview]");
      const notice = panel.locator("[data-youtube-trim-notice]");
      const toggle = panel.getByRole("checkbox", { name: "Present on YouTube page" });
      const editor = page.getByRole("dialog", { name: "YouTube presentation editor" });
      const sampleMoveAndFade = async (head: SavedDocument) => {
        const { resolution } = await project(head);
        if (resolution?.status !== "ready") throw new Error("Expected a resolved presentation");
        // 25 ms after fade-out starts, inside the gap between the two camera holds.
        return evaluateYouTubePresentation(resolution.input, .655);
      };
      const open = async () => {
        await card.click();
        await expect.poll(() => toggle.isChecked()).toBe(true);
        await panel.getByRole("button", { name: "Trim", exact: true }).click();
        await expect.poll(() => panel.locator("[data-occurrence-out]").isEnabled()).toBe(true);
      };
      const assertSaved = async (startFrame: number, endFrame: number, enabled = true) => {
        await expect.poll(async () => {
          const current = row(await read());
          return { range: current.visualOnlyTiming.selectedSourceRange, enabled: current.payload.youtubePresentation?.enabled };
        }).toEqual({ range: { startFrame, durationFrames: endFrame - startFrame }, enabled });
        const head = await read();
        expect(row(head).payload.youtubePresentation).toEqual({ ...authored, enabled });
        expect(head.document.activeDraft.blocks.find(block => block.id === sibling.id)).toEqual(savedSibling);
        return head;
      };
      const propose = async (edge: "in" | "out", frame: number) => {
        const input = panel.locator(`[data-occurrence-${edge}]`);
        await expect.poll(() => input.isEnabled()).toBe(true);
        await input.evaluate((element, value) => {
          element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          (element as HTMLInputElement).value = String(value);
          element.dispatchEvent(new Event("input", { bubbles: true }));
        }, frame);
        return input;
      };
      const commit = (input: Locator) => input.dispatchEvent("change");
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }, { width: 1024, height: 540 }]) {
        await page.setViewportSize(viewport);
        await page.goto(`${origin}/next/?project=${projectId}`);
        await open();
        const initial = await assertSaved(0, 8);
        // Frame 1 is still before the first authored hold. Presentation is on,
        // but moving through this leading gap changes no item status.
        const unchanged = await propose("in", 1);
        expect(await preview.isHidden()).toBe(true);
        await commit(unchanged);
        const unchangedHead = await assertSaved(1, 8);
        expect(await notice.isHidden()).toBe(true);
        const bracket = panel.getByRole("button", { name: "Transcript in bracket" });
        await expect.poll(() => bracket.isEnabled()).toBe(true);
        await bracket.press("End");
        expect(await preview.getAttribute("data-warning")).not.toBeNull();
        expect(await read()).toEqual(unchangedHead);
        await bracket.press("Escape");
        expect(await preview.isHidden()).toBe(true);
        expect(await read()).toEqual(unchangedHead);
        await bracket.press("End");
        await bracket.press("Enter");
        await expect.poll(() => notice.isVisible()).toBe(true);
        expect(row(await read()).visualOnlyTiming.selectedSourceRange?.startFrame).toBeGreaterThan(1);
        await notice.getByRole("button", { name: "Undo trim" }).click();
        await assertSaved(1, 8);
        await commit(await propose("in", 0));
        const beforeShortening = await assertSaved(0, 8);
        expect(await notice.isHidden()).toBe(true);
        const neutral = await propose("out", 7);
        expect(await preview.isVisible()).toBe(true);
        expect(await preview.getAttribute("data-warning")).toBeNull();
        await commit(neutral);
        await assertSaved(0, 7);
        await expect.poll(() => notice.isVisible()).toBe(true);
        expect(await notice.getAttribute("data-warning")).toBeNull();
        // The ordinary media descriptor may arrive before the independent
        // presentation read after Undo. Do not let the rail start a gesture
        // against that gap, or it silently loses the pre-save consequences.
        let releaseProjection: () => void = () => undefined;
        const heldProjection = new Promise<void>(resolve => { releaseProjection = resolve; });
        let projectionRequested = false;
        await page.route("**/authoring/research-media", async route => {
          const request = route.request().postDataJSON() as { action?: string; expectedRevision?: number } | null;
          if (request?.action === "presentation" && request.expectedRevision === beforeShortening.revision + 2) {
            projectionRequested = true;
            await heldProjection;
          }
          await route.continue();
        });
        let restored: SavedDocument;
        try {
          await notice.getByRole("button", { name: "Undo trim" }).click();
          restored = await assertSaved(0, 8);
          await expect.poll(() => projectionRequested).toBe(true);
          await expect.poll(() => panel.locator("[data-occurrence-play]").isEnabled()).toBe(true);
          expect(await panel.locator("[data-occurrence-out]").isDisabled()).toBe(true);
          expect(await preview.isHidden()).toBe(true);
        } finally {
          releaseProjection();
          // Drain the route handler before unregistering it or navigating;
          // otherwise the released continuation can race route teardown.
          await page.unrouteAll({ behavior: "wait" });
        }
        expect(row(restored).payload.youtubePresentation).toEqual(row(initial).payload.youtubePresentation);
        const out = await propose("out", 1);
        expect(await preview.textContent()).toContain("All presentation items excluded");
        expect(await preview.getAttribute("data-warning")).not.toBeNull();
        expect(await read()).toEqual(restored);
        await out.dispatchEvent("pointercancel");
        expect(await preview.isHidden()).toBe(true);
        expect(await read()).toEqual(restored);
        await commit(await propose("out", 1));
        await assertSaved(0, 1);
        await expect.poll(() => notice.isVisible()).toBe(true);
        expect(await notice.getAttribute("data-all-excluded")).not.toBeNull();
        await notice.locator("summary").click();
        expect(await notice.locator("li").count()).toBe(4);
        expect(await notice.textContent()).toContain("restore them automatically");
        await notice.getByRole("button", { name: "Open editor" }).click();
        const lane = editor.locator(`[data-item-id="${early}"]`);
        await expect.poll(() => lane.isEnabled()).toBe(true);
        expect(await lane.getAttribute("data-trim-status")).toBe("inactive");
        await lane.click();
        expect(await editor.getByRole("region", { name: "Presentation inspector" }).textContent()).toContain("Outside the current trim");
        expect(await editor.locator(`.yt-viewport__outline[data-overlay-id="${early}"]`).evaluate(el => getComputedStyle(el).borderTopStyle)).toBe("dotted");
        await editor.locator(`[data-item-id="${group}"]`).click();
        expect(await editor.locator(`.yt-viewport__outline[data-overlay-id="${box}"]`).getAttribute("data-trim-status")).toBe("inactive");
        await editor.getByRole("button", { name: "Done" }).click();
        await notice.getByRole("button", { name: "Undo trim" }).click();
        await assertSaved(0, 8);
        await expect.poll(() => notice.isHidden()).toBe(true);
        // In the same real control, repeatedly trim through a gap/fade and extend.
        await commit(await propose("out", 4));
        await assertSaved(0, 4);
        await expect.poll(() => notice.isVisible()).toBe(true);
        await commit(await propose("in", 2));
        const shortened = await assertSaved(2, 4);
        const shortenedSample = await sampleMoveAndFade(shortened);
        expect(shortenedSample.crop.y).toBe(0);
        expect(shortenedSample.groups[0]).toMatchObject({ id: group, status: "clipped" });
        expect(shortenedSample.groups[0]!.opacity).toBeCloseTo(.43 * .75);
        await expect.poll(() => notice.isVisible()).toBe(true);
        await commit(await propose("out", 8));
        await assertSaved(2, 8);
        await expect.poll(() => notice.isVisible()).toBe(true);
        expect(await notice.getAttribute("data-warning")).toBeNull();
        await notice.getByRole("button", { name: "Undo trim" }).click();
        await assertSaved(2, 4);
        await panel.getByRole("button", { name: "Reset to logged range" }).click();
        const extended = await assertSaved(0, 8);
        await expect.poll(() => notice.isVisible()).toBe(true);
        await notice.getByRole("button", { name: "Open editor" }).click();
        await expect.poll(() => lane.isEnabled()).toBe(true);
        expect(await lane.getAttribute("data-trim-status")).toBe("active");
        expect(await editor.locator(`[data-item-id="${late}"]`).getAttribute("data-trim-status")).toBe("active");
        const extendedSample = await sampleMoveAndFade(extended);
        const progress = (.655 - .587) / (.714 - .587);
        expect(extendedSample.crop.y).toBeCloseTo(300 * progress ** 2 * (3 - 2 * progress));
        expect(extendedSample.groups[0]!.opacity).toBeCloseTo(shortenedSample.groups[0]!.opacity, 8);
        await editor.getByRole("button", { name: "Done" }).click();
        await notice.getByRole("button", { name: "Dismiss" }).click();
        expect(await notice.isHidden()).toBe(true);
      }
      // #1839: the first save fails. Try again saves that same change, and only then
      // does the panel say what the trim did, with an Undo trim that works.
      const beforeRetry = await assertSaved(0, 8);
      const documentPuts: { clientMutationId: string; expectedRevision: number }[] = [];
      let refuseSaves = true;
      let releaseSave: () => void = () => undefined;
      const heldSave = new Promise<void>(resolve => { releaseSave = resolve; });
      await page.route(`**${path}`, async route => {
        if (route.request().method() !== "PUT") { await route.continue(); return; }
        documentPuts.push(route.request().postDataJSON() as typeof documentPuts[number]);
        if (refuseSaves) { await route.fulfill({ status: 503, json: { error: "service_unavailable" } }); return; }
        await heldSave;
        await route.continue();
      });
      try {
        await commit(await propose("out", 4));
        const tryAgain = page.getByRole("button", { name: "Try again", exact: true });
        await tryAgain.waitFor({ state: "visible" });
        const feedback = panel.locator("[data-occurrence-feedback]");
        await expect.poll(() => feedback.textContent()).toContain("Trim not applied");
        // Let the one automatic replay fail too, so only the click can save this.
        await expect.poll(() => documentPuts.length, { timeout: 10_000 }).toBe(2);
        await tryAgain.waitFor({ state: "visible" });
        expect(await notice.isHidden()).toBe(true);
        expect(await read()).toEqual(beforeRetry);
        refuseSaves = false;
        await tryAgain.click();
        await expect.poll(() => documentPuts.length).toBe(3);
        expect(await notice.isHidden()).toBe(true);
        expect(await read()).toEqual(beforeRetry);
        releaseSave();
        await expect.poll(() => notice.isVisible()).toBe(true);
        const retried = await assertSaved(0, 4);
        expect(retried.revision).toBe(beforeRetry.revision + 1);
        expect(new Set(documentPuts.map(put => put.clientMutationId)).size).toBe(1);
        expect(new Set(documentPuts.map(put => put.expectedRevision))).toEqual(new Set([beforeRetry.revision]));
        expect(await notice.getByRole("status").textContent()).toMatch(/inactive.* s selected$/u);
        expect(await notice.locator("li").count()).toBeGreaterThan(0);
        expect(await feedback.textContent()).toBe("");
        await notice.getByRole("button", { name: "Undo trim" }).click();
        await assertSaved(0, 8);
        await expect.poll(() => notice.isHidden()).toBe(true);
      } finally {
        releaseSave();
        await page.unrouteAll({ behavior: "wait" });
      }
      // Off/on keeps authored IDs; disabled trims carry no consequences.
      await expect.poll(() => toggle.isEnabled()).toBe(true);
      const beforeDisable = await assertSaved(0, 8);
      const priorPanel = await panel.elementHandle();
      let releaseDisable: () => void = () => undefined;
      const heldDisable = new Promise<void>(resolve => { releaseDisable = resolve; });
      let disableRequested = false;
      let releaseOffProjection: () => void = () => undefined;
      const heldOffProjection = new Promise<void>(resolve => { releaseOffProjection = resolve; });
      let offProjectionRequested = false;
      // Unlike enabled presentation, disabled presentation permits ordinary
      // trim before its independent presentation projection arrives. Hold
      // that exact read to force the formerly intermittent no-preview path.
      await page.route("**/authoring/research-media", async route => {
        const request = route.request().postDataJSON() as { action?: string; expectedRevision?: number } | null;
        if (request?.action === "presentation" && request.expectedRevision === beforeDisable.revision + 1) {
          offProjectionRequested = true;
          await heldOffProjection;
        }
        await route.continue();
      });
      await page.route("**/authoring/youtube-presentation", async route => {
        disableRequested = true;
        await heldDisable;
        await route.continue();
      });
      try {
        await toggle.uncheck();
        await expect.poll(() => disableRequested).toBe(true);
        expect(await toggle.isChecked()).toBe(false);
        expect(await toggle.isDisabled()).toBe(true);
        expect(await panel.locator("[data-occurrence-out]").isDisabled()).toBe(true);
        expect(await read()).toEqual(beforeDisable);
        releaseDisable();
        const disabled = await assertSaved(0, 8, false);
        expect(disabled.revision).toBe(beforeDisable.revision + 1);
        // The saved head can arrive before the Footage panel remounts. Wait
        // for the old owner to detach; propose waits for the replacement trim
        // control to enable even while its presentation projection is held.
        await expect.poll(() => priorPanel.evaluate(el => el.isConnected)).toBe(false);
        await expect.poll(() => offProjectionRequested).toBe(true);
        const quiet = await propose("out", 1);
        expect(await quiet.inputValue()).toBe("1");
        const pendingEntry = panel.locator("[data-youtube-presentation-entry]");
        expect(await pendingEntry.isHidden()).toBe(true);
        expect(await pendingEntry.locator('input[type="checkbox"]').isDisabled()).toBe(true);
        expect(await preview.isHidden()).toBe(true);
        expect(await preview.getAttribute("data-warning")).toBeNull();
        expect(pageErrors).toEqual([]);
        // Prove the released proposal actually crosses the mounted writer
        // boundary; a lost gesture and a refused save must not look alike.
        const [quietRequest] = await Promise.all([
          page.waitForRequest(request => request.method() === "POST" &&
            new URL(request.url()).pathname === "/authoring/research-trim"),
          commit(quiet),
        ]);
        expect(quietRequest.postDataJSON()).toMatchObject({ expectedRevision: disabled.revision,
          command: { kind: "trim_research_clip", clipRowId: rowId, edge: "range", startFrame: 0, endFrame: 1 } });
        await assertSaved(0, 1, false);
        expect(await notice.isHidden()).toBe(true);
        expect(pageErrors).toEqual([]);
      } finally {
        releaseDisable();
        releaseOffProjection();
        await priorPanel.dispose();
        await page.unrouteAll({ behavior: "wait" });
      }
      await expect.poll(() => toggle.isEnabled()).toBe(true);
      expect(await toggle.isChecked()).toBe(false);
      let releaseEnable: () => void = () => undefined;
      const heldEnable = new Promise<void>(resolve => { releaseEnable = resolve; });
      let enableRequested = false;
      const disabledPanel = await panel.elementHandle();
      await page.route("**/authoring/youtube-presentation", async route => {
        enableRequested = true;
        await heldEnable;
        await route.continue();
      });
      try {
        await toggle.check();
        await expect.poll(() => enableRequested).toBe(true);
        expect(await toggle.isChecked()).toBe(true);
        expect(await toggle.isDisabled()).toBe(true);
        expect(await panel.getByRole("button", { name: "Edit presentation" }).isDisabled()).toBe(true);
        await assertSaved(0, 1, false);
      } finally {
        releaseEnable();
        await page.unrouteAll({ behavior: "wait" });
      }
      await assertSaved(0, 1);
      await expect.poll(() => disabledPanel.evaluate(node => node.isConnected)).toBe(false);
      await disabledPanel.dispose();
      await expect.poll(() => toggle.isEnabled()).toBe(true);
      expect(await toggle.isChecked()).toBe(true);
      expect(await notice.isHidden()).toBe(true);
      await panel.getByRole("button", { name: "Reset to logged range" }).click();
      const head = await assertSaved(0, 8);
      await expect.poll(() => notice.isVisible()).toBe(true);
      await notice.getByRole("button", { name: "Dismiss" }).click();
      // An actual stale host request cannot propose a different saved document.
      const stale = await appRequest(page, "/authoring/research-trim", "POST", { ...basis(head), expectedRevision: head.revision - 1,
        command: { kind: "trim_research_clip", clipRowId: rowId, edge: "range", startFrame: 0, endFrame: 1 } });
      expect(stale.status).toBe(409);
      await page.route("**/authoring/research-trim", route => route.fulfill({ status: 403, contentType: "application/json", body: '{}' }));
      await commit(await propose("out", 1));
      await expect.poll(() => panel.locator("[data-occurrence-feedback]").textContent()).toContain("Trim not applied");
      expect(await read()).toEqual(head);
      expect(await notice.isHidden()).toBe(true);
      await page.unroute("**/authoring/research-trim");
      await page.reload();
      await open();
      const reloaded = await assertSaved(0, 8);
      expect(await notice.isHidden()).toBe(true);
      // Leave a real proposal uncommitted, close its owner, and switch to the
      // sibling. Neither the proposal nor a late projection can cross owners.
      await propose("out", 1);
      expect(await preview.isVisible()).toBe(true);
      await panel.getByRole("button", { name: "Close occurrence footage" }).click();
      await expect.poll(() => panel.count()).toBe(0);
      const siblingCard = page.locator(`[data-z31-footage][data-z31-row="${sibling.id}"]`);
      await siblingCard.click();
      await expect.poll(() => siblingCard.getAttribute("aria-expanded")).toBe("true");
      expect(await notice.isHidden()).toBe(true);
      expect(await preview.isHidden()).toBe(true);
      expect(await read()).toEqual(reloaded);
    } finally {
      presentationFixture = undefined;
      researchClips = originalCatalog;
      transcriptWorkspace = undefined;
      researchMedia = undefined;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 240_000);
  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#1517 mounted authorized highlights at $width x $height", async (size) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      const originalCatalog = researchClips;
      const candidate = { ...loggedClip, selection: { ...loggedClip.selection,
        exportStartMs: 500, exportEndMs: 834, transcriptStartMs: 542, transcriptEndMs: 792 } };
      researchClips = [candidate];
      try {
        const projectId = await createProject(page, origin, "Mounted YouTube highlights");
        const rowId = randomUUID(), payloadId = randomUUID();
        const args = { rowId, payloadId, orderKey: "clip", candidate };
        const unresolved = createResearchClipOccurrenceV2(args);
        const transcriptVersionId = randomUUID(), selection = candidate.selection;
        const clock = {
          schemaVersion: 1 as const, transcriptVersionId, trackId: selection.trackId,
          trackVersion: selection.transcriptVersion, trackContentSha256: "a".repeat(64),
          alignmentFingerprint: "b".repeat(64), alignmentAudioSha256: `sha256:${"c".repeat(64)}`,
          firstFrame: { numerator: 12004, denominator: 24000 },
          frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8,
        };
        const mediaRoot = await realpath(await mkdtemp(join(directory, "youtube-highlights-")));
        const media = await makeResearchBindingProofMedia(mediaRoot, unresolved.researchClip!, rowId, payloadId,
          clock, { numerator: 0, denominator: 1 });
        const cut = join(mediaRoot, "Research Clips", candidate.id, String(candidate.version), media.digest.slice(7));
        await mkdir(cut, { recursive: true });
        await cp(media.folder, cut, { recursive: true });
        researchMedia = { projectId, mediaRoot, exportRoot: join(mediaRoot, "unused-export"),
          python: media.python, cwd: REPOSITORY_ROOT };
        const row = createResearchClipOccurrenceV2({ ...args, frameBinding: media.binding,
          selectedRange: { startFrame: 1, endFrame: 8 } });
        row.payload.audioPolicy = "full";
        const model = documentFixture(projectId).document;
        model.activeDraft = { blocks: [row], supportingItems: [] };
        await saveDocumentFixture(page, projectId, model);
        const tokens = [550, 590, 640, 690, 740].map((startMs, index) => ({
          id: randomUUID(), segmentId: index < 2 ? selection.firstSegmentId : selection.lastSegmentId,
          text: "repeat", startMs, endMs: startMs + 10, alignmentStatus: "acoustic",
        }));
        transcriptWorkspace = {
          schemaVersion: 1, catalogState: "active_verified", transcriptVersionId,
          projectId: candidate.projectId, catalogVideoId: candidate.catalogVideoId,
          youtubeVideoId: candidate.video.youtubeVideoId,
          english: { track: { id: selection.trackId, version: selection.transcriptVersion,
            videoId: candidate.video.youtubeVideoId, contentSha256: clock.trackContentSha256,
            alignment: { fingerprint: clock.alignmentFingerprint, audio: {
              hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 16000,
            } } },
          segments: [{ id: selection.firstSegmentId, trackId: selection.trackId, startMs: 542, endMs: 630, text: "repeat repeat" },
            { id: selection.lastSegmentId, trackId: selection.trackId, startMs: 630, endMs: 792, text: "repeat repeat repeat" }],
          tokens },
        };
        const { PNG } = createRequire(import.meta.url)("pngjs") as {
          PNG: { new(options: { width: number; height: number }): { data: Buffer };
            sync: { write(png: { data: Buffer }): Buffer } };
        };
        const image = new PNG({ width: 1280, height: 2880 });
        image.data.fill(255);
        const png = PNG.sync.write(image);
        const pin = { captureId: randomUUID(), revisionId: randomUUID(),
          rasterDigest: "sha256:" + createHash("sha256").update(png).digest("hex") };
        const pins = { capture: pin, template: { projectRevisionId: "revision_" + "a".repeat(24),
          packageDigest: "sha256:" + "b".repeat(64) } };
        presentationFixture = { projectId, rowId, payloadId, pins, raster: { pin, png } };
        await restartHostAndDatabase();
        await page.setViewportSize(size);
        const read = async () => {
          const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
          expect(response.status).toBe(200);
          const head = response.body as SavedDocument;
          const owner = head.document.activeDraft.blocks.find(item => item.id === rowId);
          if (owner?.type !== "visual_only") throw new Error("Saved Footage owner missing");
          return { revision: head.revision, saved: owner.payload.youtubePresentation, range: owner.visualOnlyTiming.selectedSourceRange };
        };
        const writes: string[] = [];
        page.on("request", request => {
          if (request.method() === "PUT" && new URL(request.url()).pathname.endsWith("/document")) writes.push(request.url());
        });
        await page.goto(`${origin}/next/?project=${projectId}`);
        const card = page.locator(`[data-z31-footage][data-z31-row="${rowId}"]`);
        const entry = page.locator("[data-youtube-presentation-entry]");
        const editor = page.getByRole("dialog", { name: "YouTube presentation editor" });
        const canvas = editor.getByLabel("YouTube source page");
        const toolbar = editor.locator(".youtube-timeline__toolbar");
        const add = toolbar.getByRole("button", { name: "Add highlight", exact: true });
        const word = editor.locator(`[data-word-id="${tokens[1]!.id}"]`);
        await card.click();
        await entry.getByRole("checkbox", { name: "Present on YouTube page" }).check({ timeout: 30_000 });
        await expect.poll(async () => (await read()).saved?.enabled, { timeout: 30_000 }).toBe(true);
        await entry.getByRole("button", { name: "Edit presentation" }).click({ timeout: 30_000 });
        const choose = async () => {
          await add.click({ timeout: 30_000 });
          await word.click();
          await expect.poll(() => canvas.getAttribute("data-mode")).toBe("draw");
        };
        const drag = async (x: number, y: number, dx: number, dy: number) => {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y + dy, { steps: 3 });
          await page.mouse.up();
        };
        const center = async () => {
          const box = (await canvas.boundingBox())!;
          return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        };
        await choose();
        const initial = await read();
        await page.keyboard.press("Escape");
        await expect.poll(() => canvas.getAttribute("data-mode")).toBe("select");
        expect(await read()).toEqual(initial);
        await choose();
        const zoom = editor.getByLabel("Source zoom");
        for (let i = 0; i < 30 && (await zoom.textContent()) !== "400%"; i++) {
          const previous = await zoom.textContent();
          await editor.getByRole("button", { name: "Zoom in" }).click();
          await expect.poll(() => zoom.textContent()).not.toBe(previous);
        }
        expect(await zoom.textContent()).toBe("400%");
        const p = await center();
        await drag(p.x, p.y, 6, 6);
        await drag(p.x, p.y, 6, 30);
        expect(await read()).toEqual(initial);
        const imageBox = (await editor.getByAltText("Captured YouTube page").boundingBox())!;
        await drag(p.x, p.y, 40, 48);
        await expect.poll(async () => (await read()).saved?.groups.length, { timeout: 30_000 }).toBe(1);
        await expect.poll(() => editor.getByRole("button", { name: "Undo", exact: true }).isEnabled()).toBe(true);
        const first = await read();
        expect(first.revision).toBe(initial.revision + 1);
        const group = first.saved!.groups[0]!, box = group.boxes[0];
        expect(group.on).toMatchObject({ text: "repeat", ref: { tokenId: tokens[1]!.id }, ordinal: 1 });
        expect(group).toMatchObject({ fadeInSeconds: .3, fadeOutSeconds: .3 });
        expect(group.off).toBeUndefined();
        expect(box.x).toBeCloseTo((p.x - imageBox.x) / 4, 1);
        expect(box.y).toBeCloseTo((p.y - imageBox.y) / 4, 1);
        expect(box.width).toBeCloseTo(10, 2);
        expect(box.height).toBeCloseTo(12, 2);
        const undo = editor.getByRole("button", { name: "Undo", exact: true });
        const selectedBox = (role: string) => editor.locator(`[data-kind="highlight"][data-state="selected"][data-hit-role="${role}"]`);
        const dragSelected = async (role: string, dx: number, dy: number) => {
          await expect.poll(() => undo.isEnabled(), { timeout: 30_000 }).toBe(true);
          const rect = (await selectedBox(role).boundingBox())!;
          await drag(Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2), dx, dy);
        };
        await dragSelected("body", 20, 16);
        await expect.poll(async () => (await read()).saved?.groups[0]?.boxes[0]?.x, { timeout: 30_000 }).toBeCloseTo(box.x + 5, 1);
        expect((await read()).saved!.groups[0]!.boxes[0]).toMatchObject({ id: box.id, width: box.width, height: box.height });
        await undo.click();
        await expect.poll(async () => (await read()).saved?.groups[0]?.boxes[0], { timeout: 30_000 }).toEqual(box);
        for (const [role, dx, dy] of [["nw", -12, -12], ["ne", 12, -12], ["sw", -12, 12], ["se", 12, 12]] as const) {
          const before = await read();
          await dragSelected(role, dx, dy);
          await expect.poll(async () => (await read()).revision, { timeout: 30_000 }).toBe(before.revision + 1);
          const resized = (await read()).saved!.groups[0]!.boxes[0];
          expect(resized.id).toBe(box.id);
          expect(resized.width).toBeCloseTo(box.width + 3, 1);
          expect(resized.height).toBeCloseTo(box.height + 3, 1);
          expect(resized.x + (dx < 0 ? resized.width : 0)).toBeCloseTo(box.x + (dx < 0 ? box.width : 0), 1);
          expect(resized.y + (dy < 0 ? resized.height : 0)).toBeCloseTo(box.y + (dy < 0 ? box.height : 0), 1);
          await undo.click();
          await expect.poll(async () => (await read()).saved?.groups[0]?.boxes[0], { timeout: 30_000 }).toEqual(box);
        }
        const beforeAppend = await read();
        await editor.getByRole("button", { name: "Add box", exact: true }).click();
        await expect.poll(() => canvas.getAttribute("data-mode")).toBe("draw");
        await drag(p.x - 64, p.y - 40, 40, 32);
        await expect.poll(async () => (await read()).saved?.groups[0]?.boxes.length, { timeout: 30_000 }).toBe(2);
        const two = await read();
        expect(two.revision).toBe(beforeAppend.revision + 1);
        expect(two.saved!.groups[0]!.boxes[0]).toEqual(box);
        for (let count = 2; count <= 5; count++) {
          await choose();
          const point = await center();
          await drag(point.x + 24, point.y - 48, 32, 28);
          await expect.poll(async () => (await read()).saved?.groups.length, { timeout: 30_000 }).toBe(count);
          await expect.poll(() => add.isEnabled()).toBe(true);
        }
        const crowded = await read();
        expect(crowded.saved?.groups[0]).toEqual(two.saved?.groups[0]);
        expect(crowded.saved?.capture).toEqual(pins.capture);
        expect(crowded.range).toEqual(initial.range);
        const lane = editor.getByLabel("Highlight lane");
        const scroll = editor.getByLabel("Scroll word timeline");
        for (const item of crowded.saved!.groups) {
          const button = lane.locator(`[data-item-id="${item.id}"]`);
          await button.click();
          expect(await button.getAttribute("aria-pressed")).toBe("true");
          expect(await add.isVisible()).toBe(true);
          expect(await toolbar.getByRole("button", { name: "Add camera frame" }).isVisible()).toBe(true);
          expect(await scroll.evaluate(node => {
            const strip = node.querySelector(".youtube-timeline__pinned")!.getBoundingClientRect();
            const bounds = node.getBoundingClientRect();
            return strip.top >= bounds.top - 1 && strip.bottom <= bounds.bottom + 1;
          })).toBe(true);
        }
        const last = crowded.saved!.groups.at(-1)!;
        const end = lane.locator(`[data-highlight-id="${last.id}"][data-edge="end"]`);
        await end.press("ArrowLeft");
        await expect.poll(async () => (await read()).saved?.groups.at(-1)?.off?.ref.tokenId, { timeout: 30_000 }).toBe(tokens.at(-1)!.id);
        await editor.getByRole("button", { name: "Increase fade out" }).click();
        await expect.poll(async () => (await read()).saved?.groups.at(-1)?.fadeOutSeconds, { timeout: 30_000 }).toBe(.4);
        // The document can be saved before the editor refreshes. Unlike click(), press() doesn't wait for enabled.
        await expect.poll(() => end.isEnabled(), { timeout: 30_000 }).toBe(true);
        await end.press("ArrowRight");
        await expect.poll(async () => (await read()).saved?.groups.at(-1)?.off, { timeout: 30_000 }).toBeUndefined();
        const firstItem = lane.locator(`[data-item-id="${group.id}"]`);
        await firstItem.click();
        await editor.getByRole("button", { name: "Remove box", exact: true }).click();
        await expect.poll(async () => (await read()).saved?.groups[0]?.boxes.length, { timeout: 30_000 }).toBe(1);
        await editor.getByRole("button", { name: "Undo", exact: true }).click();
        await expect.poll(async () => (await read()).saved?.groups[0], { timeout: 30_000 }).toEqual(two.saved!.groups[0]);
        await editor.getByRole("button", { name: "Delete highlight", exact: true }).click();
        await expect.poll(async () => (await read()).saved?.groups.length, { timeout: 30_000 }).toBe(4);
        const editorUndo = editor.getByRole("button", { name: "Undo", exact: true });
        await expect.poll(() => editorUndo.isEnabled(), { timeout: 30_000 }).toBe(true);
        await page.keyboard.press("ControlOrMeta+z");
        await expect.poll(async () => (await read()).saved?.groups[0], { timeout: 30_000 }).toEqual(two.saved!.groups[0]);
        expect(await editor.isVisible()).toBe(true);
        const retained = await read();
        await editor.getByRole("button", { name: "Done", exact: true }).click();
        await page.reload();
        await card.click();
        await entry.getByRole("button", { name: "Edit presentation" }).click({ timeout: 30_000 });
        await expect.poll(() => add.isEnabled(), { timeout: 30_000 }).toBe(true);
        expect(await read()).toEqual(retained);
        await firstItem.click();
        researchVisible = false;
        await editor.getByRole("button", { name: "Increase fade in" }).click();
        await expect.poll(() => editor.getByRole("button", { name: "Increase fade in" }).getAttribute("aria-disabled"),
          { timeout: 30_000 }).toBe("true");
        expect(await read()).toEqual(retained);
        expect(writes).toEqual([]);
      } finally {
        researchVisible = true;
        researchClips = originalCatalog;
        researchMedia = undefined;
        transcriptWorkspace = undefined;
        presentationFixture = undefined;
        await page.close();
        await restartHostAndDatabase();
      }
    }, 240_000,
  );

  it("#1516 real seeded Footage camera persists authored edits at both sizes", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const originalCatalog = researchClips;
    const candidate = { ...loggedClip, selection: { ...loggedClip.selection,
      exportStartMs: 500, exportEndMs: 834, transcriptStartMs: 542, transcriptEndMs: 792 } };
    researchClips = [candidate];
    try {
      const projectId = await createProject(page, origin, "Camera authored gesture proof");
      const rowId = randomUUID(), payloadId = randomUUID();
      const row = createResearchClipOccurrenceV2({ rowId, payloadId, orderKey: "camera-seed", candidate });
      const selection = row.researchClip!.loggedSelection;
      const transcriptVersionId = randomUUID();
      const clock = { schemaVersion: 1 as const, transcriptVersionId,
        trackId: selection.trackId, trackVersion: selection.transcriptVersion,
        trackContentSha256: "a".repeat(64), alignmentFingerprint: "b".repeat(64),
        alignmentAudioSha256: `sha256:${"c".repeat(64)}`,
        firstFrame: { numerator: 12004, denominator: 24000 },
        frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8 };
      const mediaRoot = await realpath(await mkdtemp(join(directory, "camera-seed-")));
      const media = await makeResearchBindingProofMedia(mediaRoot, row.researchClip!, rowId, payloadId,
        clock, { numerator: 0, denominator: 1 });
      const exportRoot = join(mediaRoot, "exports");
      await mkdir(exportRoot, { recursive: true });
      await cp(dirname(media.path), join(exportRoot, candidate.id), { recursive: true });
      // Seed the verified, content-addressed project cut. Presentation reads
      // are deliberately non-materializing and cannot acquire an export.
      const cutParent = join(mediaRoot, "Research Clips", candidate.id, String(candidate.version));
      await mkdir(cutParent, { recursive: true });
      await cp(media.folder, join(cutParent, media.digest.slice("sha256:".length)), { recursive: true });
      researchMedia = { projectId, mediaRoot, exportRoot, python: media.python, cwd: REPOSITORY_ROOT };
      const tokens = [["Alpha", 550, 566], ["brief", 566, 581], ["beta", 587, 619],
        ["gamma", 630, 661], ["delta", 667, 698], ["final", 714, 740]].map(([text, startMs, endMs], index) => ({
        id: randomUUID(), segmentId: index < 3 ? selection.firstSegmentId : selection.lastSegmentId,
        text, startMs, endMs, alignmentStatus: "acoustic",
      }));
      transcriptWorkspace = { schemaVersion: 1, catalogState: "active_verified", transcriptVersionId,
        projectId: candidate.projectId, catalogVideoId: candidate.catalogVideoId, youtubeVideoId: candidate.video.youtubeVideoId,
        english: { track: { id: selection.trackId, version: selection.transcriptVersion,
          videoId: candidate.video.youtubeVideoId, contentSha256: clock.trackContentSha256,
          alignment: { fingerprint: clock.alignmentFingerprint, audio: {
            hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 16000 } } },
        segments: [
          { id: selection.firstSegmentId, trackId: selection.trackId, startMs: 542, endMs: 650, text: "Alpha beta" },
          { id: selection.lastSegmentId, trackId: selection.trackId, startMs: 650, endMs: 792, text: "Gamma delta final" },
        ], tokens } };
      const raster = captureFixture(presentationPins().capture);
      presentationFixture = { projectId, rowId, payloadId, pins: { ...presentationPins(), capture: raster.pin }, raster };
      await restartHostAndDatabase();
      const seeded = editableDocumentFixture(projectId, "Camera fixture");
      const bound = createResearchClipOccurrenceV2({ rowId, payloadId, orderKey: row.orderKey, candidate,
        frameBinding: media.binding });
      bound.payload.audioPolicy = "full";
      seeded.document.activeDraft = { blocks: [bound], supportingItems: [] };
      await saveDocumentFixture(page, projectId, seeded.document);
      const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      const projection = async () => {
        const head = await read();
        const result = await appRequest(page, "/authoring/research-media", "POST", { timelineProjectId: projectId,
          expectedRevision: head.revision, expectedDigest: head.digest, expectedRowEditRevision: head.document.rowEditRevision ?? 0,
          rowId, payloadId, action: "presentation" });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
        return result.body as YouTubePresentationProjection;
      };
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(viewport);
        await page.goto(`${origin}/next/?project=${projectId}`);
        await page.locator(`[data-z31-row="${rowId}"]`).click();
        const toggle = page.getByLabel("Present on YouTube page");
        await toggle.waitFor({ state: "visible" });
        if (!(await projection()).saved?.enabled) {
          const revision = (await read()).revision;
          // The trusted write resets the control to the acknowledged state
          // while pending, then remounts it on the saved projection.
          await toggle.click();
          await expect.poll(async () => (await read()).revision).toBe(revision + 1);
          expect((await projection()).saved?.enabled).toBe(true);
        }
        await expect.poll(() => toggle.isChecked()).toBe(true);
        await page.getByRole("button", { name: "Edit presentation" }).click();
        const editor = page.getByRole("dialog", { name: "YouTube presentation editor" });
        const lane = editor.getByLabel("Camera lane", { exact: true });
        const details = editor.getByLabel("Presentation inspector");
        const transition = editor.getByLabel("Camera transition", { exact: true });
        const saved = async () => (await projection()).saved!;
        const change = async (action: () => Promise<void>) => {
          const revision = (await read()).revision;
          await action();
          await expect.poll(async () => (await read()).revision).toBe(revision + 1);
          await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
        };
        const add = async (index: number, name: string) => {
          const wordId = tokens[index]!.id;
          const framing = (await projection()).framings.find(preset => preset.name === name)!;
          await change(async () => {
            await editor.getByRole("button", { name: "Add camera frame", exact: true }).first().click();
            await editor.getByRole("group", { name: "Choose a framing" }).getByRole("button", { name }).click();
            await editor.locator(`[data-word-id="${wordId}"]`).click();
          });
          const added = (await saved()).frames.find(frame => frame.first.ref.tokenId === wordId)!;
          expect(added).toMatchObject({ crop: framing.crop, preset: framing.key });
          return added;
        };
        const a = await add(0, "Video");
        await editor.getByRole("button", { name: "Show all frames", exact: true }).click();
        const corner = editor.locator(`[data-overlay-id="${a.id}"][data-hit-role="se"]`);
        const outline = editor.locator(`[data-overlay-id="${a.id}"][data-hit-role="body"]`);
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const box = await corner.boundingBox(), frameBox = await outline.boundingBox();
        if (!box || !frameBox) throw new Error("Missing selected camera corner");
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        const hit = await corner.evaluate((el, pt) => {
          const describe = (node: Element | null) => node && ({ tag: node.tagName, className: node.getAttribute("class"),
            rect: node.getBoundingClientRect().toJSON() as unknown, scrollTop: node.scrollTop });
          const actual = document.elementFromPoint(pt.x, pt.y);
          return { matches: actual === el, actual: describe(actual), handle: describe(el),
            canvas: describe(el.closest(".yt-viewport__canvas")), upper: describe(el.closest(".yt-editor__upper")),
            shell: describe(el.closest(".yt-editor")) };
        }, { x, y });
        expect(hit.matches, JSON.stringify(hit)).toBe(true);
        await change(async () => {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x - frameBox.width / 3, y - frameBox.height / 3, { steps: 4 });
          await expect.poll(async () => (await outline.boundingBox())?.width ?? Infinity).toBeLessThan(frameBox.width);
          expect((await saved()).frames[0]!.crop).toEqual(a.crop);
          await page.mouse.up();
        });
        const cropped = (await saved()).frames[0]!;
        expect(cropped.crop.width).toBeLessThan(a.crop.width);
        await change(() => page.keyboard.press("Control+z"));
        expect((await saved()).frames[0]!.crop).toEqual(a.crop);
        await change(() => page.keyboard.press("Control+Shift+z"));
        expect((await saved()).frames[0]!.crop).toEqual(cropped.crop);
        // #2004: a framing past the page edge is saved as chosen.
        const b = await add(2, "Whole player");
        expect(b.crop.x).toBeLessThan(0);
        const pair = lane.locator(`[data-from="${a.id}"][data-to="${b.id}"]`);
        await pair.click();
        await change(() => transition.getByRole("button", { name: "Linear", exact: true }).click());
        expect(await pair.getAttribute("data-type")).toBe("linear");
        await lane.locator(`[data-item-id="${a.id}"]`).click();
        const endEdge = lane.getByRole("button", { name: "Frame A end edge", exact: true });
        await change(() => endEdge.press("ArrowRight"));
        expect(await pair.getAttribute("data-type")).toBe("touching");
        expect(await transition.getByRole("button", { name: "Linear", exact: true }).isDisabled()).toBe(true);
        await change(() => endEdge.press("ArrowLeft"));
        await pair.click();
        expect(await pair.getAttribute("data-type")).toBe("linear");
        const linear = await saved();
        await change(() => transition.getByRole("button", { name: "Cut", exact: true }).click());
        expect(await pair.getAttribute("data-type")).toBe("cut");
        expect(await saved()).toEqual({ ...linear, frames: linear.frames.map(frame =>
          frame.id === a.id ? { ...frame, outgoing: "cut" } : frame) });
        // #2004: the key straight after the header's own Undo or Redo stays in the editor. If it reached the
        // script's Undo it would take back more than this step and close the editor.
        const onButton = (name: string) => editor.getByRole("button", { name, exact: true }).evaluate(node => node === document.activeElement);
        const cut = await saved();
        await change(() => editor.getByRole("button", { name: "Undo", exact: true }).click());
        expect(await saved()).toEqual(linear);
        expect(await onButton("Undo")).toBe(true);
        await change(() => page.keyboard.press("Control+Shift+z"));
        expect(await saved()).toEqual(cut);
        await change(async () => {
          await editor.getByRole("button", { name: "Undo", exact: true }).click();
          await page.keyboard.press("Control+z"); // while that one is still saving
        });
        expect(await saved()).toEqual(linear);
        await change(() => editor.getByRole("button", { name: "Redo", exact: true }).click());
        expect(await onButton("Redo")).toBe(true);
        await change(() => page.keyboard.press("Control+z"));
        expect(await saved()).toEqual(linear);
        expect(await editor.count()).toBe(1);
        expect(await pair.getAttribute("data-type")).toBe("linear");
        expect(await pair.getAttribute("aria-pressed")).toBe("true");
        // Reopened, the framing past the page is still there and still the one that was chosen.
        await editor.getByRole("button", { name: "Done", exact: true }).click();
        await page.goto(`${origin}/next/?project=${projectId}`);
        await page.locator(`[data-z31-row="${rowId}"]`).click();
        await page.getByRole("button", { name: "Edit presentation" }).click();
        await lane.locator(`[data-item-id="${b.id}"]`).click();
        expect(await editor.locator(".yt-editor__inspector").getByRole("button", { name: "Whole player", exact: true }).getAttribute("aria-pressed")).toBe("true");
        expect(await saved()).toEqual(linear);
        if (process.env.VERA_2004_SCREENSHOTS) await page.screenshot({ path: `${process.env.VERA_2004_SCREENSHOTS}/app-${viewport.width}.png` });
        for (const id of [a.id, b.id]) {
          await lane.locator(`[data-item-id="${id}"]`).click();
          await change(() => details.getByRole("button", { name: "Delete camera frame" }).click());
        }
        expect((await saved()).frames).toEqual([]);
        await editor.getByRole("button", { name: "Done", exact: true }).click();
        expect(await editor.count()).toBe(0);
        expect((await projection()).saved?.capture).toEqual(raster.pin);
      }
    } finally {
      presentationFixture = undefined;
      researchMedia = undefined;
      transcriptWorkspace = undefined;
      researchClips = originalCatalog;
      await page.close();
      await restartHostAndDatabase();
    }
  }, 180_000);

  it("#83 binds a Research clip after a wordless visual append preserves its default hold", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const originalCatalog = researchClips;
    researchClips = [{ ...loggedClip, selection: { ...loggedClip.selection,
      exportStartMs: 500, exportEndMs: 834, transcriptStartMs: 542, transcriptEndMs: 792 } }];
    try {
      const projectId = await createProject(page, origin, "Bind after preserved wordless hold");
      const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
      await saveDocumentFixture(page, projectId, seeded.document);
      await exposeVisualTestApi(page);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor();
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => (await appRequest(page, path)).body as SavedDocument;
      const findRoot = (head: SavedDocument) => {
        const row = head.document.activeDraft.blocks.find(item => item.type === "visual_only" && item.researchClip?.clipId === loggedClip.id);
        if (row?.type !== "visual_only") throw new Error("Research occurrence missing");
        return row;
      };
      const row = seeded.document.activeDraft.blocks.find(item => item.id === seeded.rowId)!;
      const next = seeded.document.activeDraft.blocks[seeded.document.activeDraft.blocks.indexOf(row) + 1];
      const picker = { researchProjectId: loggedClip.projectId, clipId: loggedClip.id, clipVersion: loggedClip.version };
      expect(await page.evaluate(({ picker, destination }) => window.__veraVisualTest!.queueResearchClipInsert({
        ...picker, placement: { kind: "gap", destination },
      }), { picker, destination: { sectionId: null, afterRowId: row.id, beforeRowId: next?.id ?? null } })).toBe(true);
      await expect.poll(async () => (await read()).document.activeDraft.blocks.some(item =>
        item.type === "visual_only" && item.researchClip?.clipId === loggedClip.id)).toBe(true);
      const initial = findRoot(await read());
      expect(initial.frameBinding).toBeUndefined();
      const wordless = page.locator(`[data-row-id="${initial.id}"]`);
      await wordless.getByRole("button", { name: "+ Visual" }).click();
      await wordless.getByRole("menu", { name: "Add wordless visual" }).getByRole("menuitem", { name: "Onscreen Placeholder" }).click();
      await expect.poll(async () => findRoot(await read()).additionalVisuals?.length).toBe(1);
      const appended = await read();
      const before = findRoot(appended);
      expect(before.visualOnlyTiming.systemPreservedDefaultHold).toBe(true);
      expect(before.visualOnlyTiming.durationOverrideMs).toBeGreaterThan(0);
      const mediaRoot = await realpath(await mkdtemp(join(directory, "bind-hold-")));
      const media = await makeResearchBindingProofMedia(mediaRoot, transcriptResearchClipV2(before.researchClip)!, before.id, before.payload.payloadId);
      const exportRoot = join(mediaRoot, "exports");
      await mkdir(exportRoot);
      await cp(dirname(media.path), join(exportRoot, loggedClip.id), { recursive: true });
      researchMedia = { projectId, mediaRoot, exportRoot,
        python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python"), cwd: REPOSITORY_ROOT };
      await restartHostAndDatabase();
      const bind = (basis: SavedDocument) => appRequest(page, "/authoring/research-media", "POST", {
        timelineProjectId: projectId, clipRowId: before.id, action: "bind", expectedRevision: basis.revision,
        expectedDigest: basis.digest, expectedRowEditRevision: basis.document.rowEditRevision ?? 0,
      });
      const result = await bind(appended);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      const bound = await read();
      const resolved = findRoot(bound);
      expect(resolved.visualOnlyTiming).toEqual({ kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 8 } });
      expect(resolved.frameBinding?.loggedEndFrame).toBe(8);
      expect(resolved.researchClip).toEqual(before.researchClip);
      expect(resolved.additionalVisuals).toEqual(before.additionalVisuals);
      expect(resolved.payload.payloadId).toBe(before.payload.payloadId);
      await page.reload();
      expect(findRoot(await read())).toEqual(resolved);
      expect((await bind(bound)).status).toBe(200);
      expect((await read()).revision).toBe(bound.revision);
    } finally {
      researchClips = originalCatalog;
      researchMedia = undefined;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 90_000);

  it("#83 unconfigured playback leaves the saved occurrence and Library independent", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Occurrence inspector");
    const model = editableDocumentFixture(projectId, "alpha beta").document;
    const first = researchOccurrence(880500);
    const second = researchOccurrence(880600);
    second.visualOnlyTiming.selectedSourceRange = { startFrame: 12, durationFrames: 96 };
    model.activeDraft = { blocks: [first, second], supportingItems: [] };
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    const before = (await appRequest(page, path)).body;
    const panel = page.locator("#occurrence-footage");
    const card = (id: string) => page.locator(`[data-row-id="${id}"] [data-inspect-footage]`);
    try {
      await page.goto(`${origin}/classic?project=${projectId}`);
      await card(first.id).click();
      expect(await panel.locator("[data-occurrence-range]").textContent()).toContain("24–60");
      await expect.poll(() => panel.locator("[data-occurrence-player-status]").textContent()).toContain("unavailable");
      expect(await panel.locator("[data-occurrence-play]").isDisabled()).toBe(true);
      await card(second.id).click();
      expect(await panel.locator("[data-occurrence-range]").textContent()).toContain("12–108");
      expect(await panel.locator("[data-occurrence-transcript]").textContent()).toBe("Frozen English text");
      const playable = { ...loggedClip, video: { ...loggedClip.video, youtubeVideoId: "p0W_cxbbTQA" } };
      await page.route("**/authoring/research/**/clips", route => route.fulfill({
        contentType: "application/json", body: JSON.stringify({ clips: [playable] }),
      }));
      await page.getByRole("button", { name: "Library", exact: true }).click();
      expect(await panel.isHidden()).toBe(true);
      await page.getByLabel("Show used").check();
      await page.getByRole("button", { name: "Preview footage: Frozen research source" }).click();
      expect(await page.locator("#footage-panel [data-footage-preview-range]").textContent()).toBe("Saved range: 0.500–4.500 s");
      expect(await page.locator("iframe").count()).toBe(0);
      expect((await appRequest(page, path)).body).toEqual(before);
    } finally { await page.close(); }
  }, 30_000);

  it("#83 primary checkpoint saves, resets, undoes and reloads a bound narrated use", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Bound primary trim checkpoint");
      const { doc, row, first } = boundPrimaryFixture();
      const model = editableDocumentFixture(projectId, "alpha beta").document;
      model.activeDraft = doc.activeDraft;
      await saveDocumentFixture(page, projectId, model);
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => (await appRequest(page, path)).body as SavedDocument;
      const before = await read();
      await exposeVisualTestApi(page);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      const apply = async (command: unknown) => page.evaluate(async (intent) => {
        const app = window.__veraVisualTest!;
        return await app.queueResearchTrim(app.researchTrimBasis(), intent);
      }, command);
      const selector = { kind: "trim_research_clip", payloadId: first.payload.payloadId };
      expect(await apply({ ...selector, edge: "range", startFrame: 30, endFrame: 50 })).toBe(true);
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      const trimmed = await read();
      expect(trimmed.revision).toBe(before.revision + 1);
      expect(trimmed.document.activeDraft.blocks[0]).toMatchObject({
        id: row.id, version: row.version + 1, tokens: row.tokens, unattachedVisuals: row.unattachedVisuals!,
        primaryVisualSequence: { slots: [{ payload: {
          selectedSourceRange: { startFrame: 30, durationFrames: 20 }, sourceUsage: { sourceInFrame: 30 },
          frameBinding: first.frameBinding, researchClip: first.researchClip,
        } }] },
      });
      expect(await apply({ ...selector, edge: "reset" })).toBe(true);
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      const reset = await read();
      expect(reset.revision).toBe(trimmed.revision + 1);
      expect(reset.document.activeDraft.blocks[0]).toMatchObject({ primaryVisualSequence: { slots: [{ payload: {
        sourceUsage: { sourceInFrame: 12 }, selectedSourceRange: { startFrame: 12, durationFrames: 96 },
      } }] } });
      await page.getByRole("button", { name: "Undo Trim footage" }).first().click();
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      expect((await read()).document).toEqual(trimmed.document);
      await page.reload();
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      expect((await read()).document).toEqual(trimmed.document);
    } finally { await page.close(); }
  }, 90_000);

  it("#83 commits one verified occurrence trim/Undo and discards a response after a project switch", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const otherProject = await createProject(page, origin, "Other trim project");
    const projectId = await createProject(page, origin, "Verified trim queue");
    const model = editableDocumentFixture(projectId, "alpha beta").document;
    const first = researchOccurrence(880300);
    const sibling = researchOccurrence(880400);
    model.activeDraft = { blocks: [first, sibling], supportingItems: [] };
    await saveDocumentFixture(page, projectId, model);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    const before = await read();
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    const command = { kind: "trim_research_clip", clipRowId: first.id, edge: "range", startFrame: 30, endFrame: 50 };
    const trim = async () => page.evaluate(async (command) => {
      const app = window.__veraVisualTest!;
      return await app.queueResearchTrim(app.researchTrimBasis(), command);
    }, command);
    expect(await trim()).toBe(true);
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    const saved = await read();
    expect(saved.revision).toBe(before.revision + 1);
    expect(saved.document.activeDraft.blocks[0]).toMatchObject({
      researchClip: first.researchClip, frameBinding: first.frameBinding,
      visualOnlyTiming: { selectedSourceRange: { startFrame: 30, durationFrames: 20 } },
    });
    expect(saved.document.activeDraft.blocks[1]).toEqual(sibling);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Trim footage"]);
    expect(await trim()).toBe(false);
    expect(await read()).toEqual(saved);
    await page.getByRole("button", { name: "Undo Trim footage" }).click();
    await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
    const undone = await read();
    expect(undone.revision).toBe(saved.revision + 1);
    expect(undone.document).toEqual(before.document);
    expect(await page.locator("#undo").isDisabled()).toBe(true);

    // Hold the real host result after it is calculated, then open a different
    // project in this same page before the trim response reaches the queue.
    let release!: () => void;
    let received!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const reached = new Promise<void>((resolve) => { received = resolve; });
    await page.route("**/authoring/research-trim", async (route) => {
      const response = await route.fetch();
      received();
      await held;
      await route.fulfill({ response });
    });
    const pending = trim();
    await reached;
    try {
      await page.evaluate(async (id) => window.__veraVisualTest!.openScript(id), otherProject);
      expect(new URL(page.url()).searchParams.get("project")).toBe(otherProject);
    } finally { release(); }
    expect(await pending).toBe(false);
    expect(await read()).toEqual(undone);
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    await page.close();
  }, 90_000);

  it("does not add Undo or save when Research membership is revoked or a choice is stale", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Research refused insertion browser proof");
    const seeded = editableDocumentFixture(projectId, "one two three");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor({ state: "visible" });
    const first = seeded.document.activeDraft.blocks[0]!;
    const second = seeded.document.activeDraft.blocks[1];
    const gap = { sectionId: null, afterRowId: first.id, beforeRowId: second?.id ?? null };
    researchVisible = false;
    try {
      const refused = await page.evaluate(async ({ clip, destination }) =>
        await window.__veraVisualTest!.queueResearchClipInsert({ ...clip, placement: { kind: "gap", destination } }), {
        clip: { researchProjectId: loggedClip.projectId, clipId: loggedClip.id, clipVersion: loggedClip.version },
        destination: gap,
      });
      expect(refused).toBe(false);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
      const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
      expect((saved.body as SavedDocument).document).toEqual(seeded.document);
    } finally { researchVisible = true; await page.close(); }
  });

  it("ignores delayed overlap after reopening and suppresses partial jumps", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Range badge");
    const model = editableDocumentFixture(projectId, "alpha beta").document;
    const first = researchOccurrence(920100);
    const second = researchOccurrence(920200);
    second.visualOnlyTiming.selectedSourceRange = { startFrame: 64, durationFrames: 20 };
    model.activeDraft = { blocks: [first, second], supportingItems: [] };
    await saveDocumentFixture(page, projectId, model);
    let version = loggedClip.version;
    await page.route("**/projects/*/clips", async route => {
      await route.fulfill({ json: { clips: [{ ...loggedClip, version: ++version }] } });
    });
    await page.goto(`${origin}/classic?project=${projectId}`);
    const saved = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body;
    const before = await saved();
    let requests = 0;
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    const use = { rowId: second.id, placementId: second.id };
    await page.route("**/authoring/research-footage-overlap", async route => {
      const n = ++requests;
      const input = route.request().postDataJSON() as Record<string, unknown>;
      const clipVersion = version;
      if (n === 1) await delay;
      await route.fulfill({ json: {
        timelineProjectId: projectId, researchProjectId: loggedClip.projectId,
        basis: { revision: input.expectedRevision, digest: input.expectedDigest, rowEditRevision: input.expectedRowEditRevision },
        candidates: [{ clipId: loggedClip.id, clipVersion,
          script: { count: n === 2 ? null : n === 3 ? 0 : 1, confirmedUses: n === 3 ? [] : [use] },
          stash: { count: 1, confirmedUses: [use] } }],
      } });
    });
    const open = () => page.getByRole("button", { name: "Library", exact: true }).click();
    const close = () => page.getByRole("button", { name: "Close Library" }).click();
    const badge = page.locator(".footage-item__usage").first();
    await open();
    await expect.poll(() => requests).toBe(1);
    await close();
    const next = page.waitForResponse(response => response.url().endsWith("/research-footage-overlap"));
    await open();
    await (await next).finished();
    const late = page.waitForResponse(response => response.url().endsWith("/research-footage-overlap"));
    release();
    await (await late).finished();
    await page.getByRole("searchbox", { name: "Search Library" }).fill("Frozen research source");
    await expect.poll(() => badge.textContent()).toBe("Usage unknown");
    expect(await page.locator(".footage-item__jump").count()).toBe(0);
    await close();
    await open();
    await expect.poll(() => badge.textContent()).toBe("Unused");
    await close();
    await open();
    await page.getByLabel("Show used").check();
    await expect.poll(() => badge.textContent()).toBe("Used 1×");
    await page.getByRole("button", { name: "Jump to use 1" }).click();
    await expect.poll(() => page.locator(`[data-row-id="${second.id}"]:focus`).count()).toBe(1);
    expect(await saved()).toEqual(before);
    await page.close();
  }, 20_000);

  it("shows r29 Footage project/search/usage, does not mutate on cancel, and saves one exact gap placement", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "Research Footage sidebar");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await expect.poll(() => page.getByRole("combobox", { name: "Research project" }).inputValue())
      .toBe(loggedClip.projectId);
    const search = page.getByRole("searchbox", { name: "Search Library" });
    await search.fill("English text");
    await expect.poll(() => page.locator(".footage-item").count()).toBe(1);
    await search.fill("synthetic"); // The clip's URL and other metadata must not be searchable.
    await expect.poll(() => page.getByRole("button", { name: "Choose footage: Frozen research source" }).count()).toBe(0);
    await search.fill("Frozen research source");
    await page.getByRole("button", { name: "Choose footage: Frozen research source" }).click();
    await page.getByRole("button", { name: "Cancel choice" }).click();
    await page.getByRole("button", { name: "Close Library" }).click();
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    expect((await appRequest(page, `/authoring/projects/${projectId}/document`)).body).toMatchObject({ document: seeded.document });

    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Choose footage: Frozen research source" }).click();
    await page.getByRole("combobox", { name: "Destination gap" }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Place in script", exact: true }).click();
    await expect.poll(async () => {
      const result = await appRequest(page, `/authoring/projects/${projectId}/document`);
      return (result.body as SavedDocument).document.activeDraft.blocks.some((item) =>
        item.type === "visual_only" && item.researchClip?.clipId === loggedClip.id);
    }).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add footage"]);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Show used").check();
    await expect.poll(() => page.locator(".footage-item__usage").first().textContent()).toBe("Used 1×");
    await page.getByRole("button", { name: "Jump to use 1" }).click();
    await expect.poll(() => page.locator('[data-row-kind="visual_only"]:focus').count()).toBe(1);
    const scriptBox = await page.locator(".script-paper").boundingBox();
    expect(scriptBox?.width).toBeGreaterThan(400);
    await page.reload();
    await expect.poll(() => page.locator('[data-row-kind="visual_only"] .visual-card').count()).toBeGreaterThan(0);
    await expect.poll(() => page.locator('[data-row-kind="visual_only"] .visual-card__source-state').first().textContent())
      .toBe("Research · Playback unavailable");
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "finds and inserts older Research footage after 500 clips at $width x $height",
    async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      const previousClips = researchClips;
      const oldest = { ...loggedClip, id: researchId(990001), version: 9,
        createdAt: "2025-01-01T00:00:00Z", englishText: "Unique oldest testimony",
        video: { ...loggedClip.video, title: "Oldest archive footage" } };
      researchClips = [...Array.from({ length: 501 }, (_, i) => ({ ...loggedClip,
        id: researchId(991000 + i), createdAt: "2026-01-01T00:00:00Z" })), oldest];
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Older footage catalog");
        const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
        await saveDocumentFixture(page, projectId, seeded.document);
        const count = await appRequest(page, `/authoring/research/${projectId}/library-counts`);
        expect(count.body).toEqual({ quotes: loggedQuotes.length, clips: 502 });
        // The lifted Library keeps hidden card nodes; check its exact visible
        // badge, identity and search independently of the classic placement UI.
        await page.goto(`${origin}/next/?project=${projectId}`);
        await expect.poll(() => page.locator("#next-frame").getAttribute("data-state"), { timeout: 15_000 }).toBe("ready");
        await expect.poll(() => page.locator("[data-foot-btn]").getAttribute("aria-label")).toBe(
          `Library, ${loggedQuotes.length} quotes and 502 clips. Closes the library panel.`);
        const nextClips = page.locator("[data-z41-card]:not([data-z40-hidden])");
        await expect.poll(() => nextClips.count(), { timeout: 15_000 }).toBe(502);
        await page.locator("[data-fp-q]").fill("unique oldest testimony");
        await expect.poll(() => nextClips.count()).toBe(1);
        expect(await nextClips.first().getAttribute("data-z41-card")).toBe(oldest.id);
        expect(await nextClips.first().getAttribute("data-z41-version")).toBe(String(oldest.version));
        await page.locator("[data-fp-q]").fill("");
        await expect.poll(() => nextClips.count(), { timeout: 15_000 }).toBe(502);

        await page.goto(`${origin}/classic?project=${projectId}`);
        await page.getByRole("button", { name: "Library", exact: true }).click();
        const search = page.getByRole("searchbox", { name: "Search Library" });
        const visibleClips = page.locator(".footage-item--clip:visible");
        await expect.poll(() => visibleClips.count(), { timeout: 15_000 }).toBe(502);
        await search.fill("unique oldest testimony");
        const card = page.getByRole("button", { name: "Choose footage: Oldest archive footage" });
        await card.waitFor();
        await expect.poll(() => visibleClips.count()).toBe(1);
        await search.fill("");
        await expect.poll(() => visibleClips.count(), { timeout: 15_000 }).toBe(502);
        await search.fill("Oldest archive footage");
        await expect.poll(() => visibleClips.count()).toBe(1);
        await card.click();
        await page.getByRole("combobox", { name: "Destination gap" }).selectOption({ index: 1 });
        await page.getByRole("button", { name: "Place in script", exact: true }).click();
        const savedPin = async () => {
          const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
          return (saved.body as SavedDocument).document.activeDraft.blocks.find(row =>
            row.type === "visual_only" && row.researchClip?.clipId === oldest.id);
        };
        await expect.poll(savedPin).toMatchObject({ researchClip: { clipId: oldest.id, clipVersion: oldest.version } });
        const placed = await savedPin();
        expect(placed?.id).toBeTruthy();
        await page.reload();
        await expect.poll(savedPin).toMatchObject({ id: placed!.id, researchClip: { clipId: oldest.id, clipVersion: oldest.version } });
        await expect.poll(() => page.locator(`[data-row-id="${placed!.id}"][data-row-kind="visual_only"] .visual-card`).count()).toBe(1);
      } finally {
        researchClips = previousClips;
        await page.close();
      }
    }, 90_000);

  it("loads a sandboxed public YouTube preview only on Play, honors saved bounds, replays and tears down on switch/close", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.clock.install();
    const playable = { ...loggedClip, id: researchId(711001),
      video: { ...loggedClip.video, title: "Public playback test", youtubeVideoId: "p0W_cxbbTQA" } };
    const other = { ...playable, id: researchId(711002),
      video: { ...playable.video, title: "Second public playback", youtubeVideoId: "M7lc1UVf-VE" },
      selection: { ...playable.selection, exportStartMs: 1250, exportEndMs: 3750 } };
    const externalRequests: Array<{ url: string; referer: string | undefined }> = [];
    await page.route("**/authoring/research/**/clips", (route) => route.fulfill({ status: 200,
      contentType: "application/json", body: JSON.stringify({ clips: [playable, other, loggedClip] }) }));
    await page.route("https://www.youtube-nocookie.com/**", (route) => {
      externalRequests.push({ url: route.request().url(), referer: route.request().headers()["referer"] });
      return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><html><body><script>
        window.commands = [];
        window.listenMessages = [];
        let ready = false;
        const emit = (event, info) => parent.postMessage(JSON.stringify({ event, info }), '*');
        window.emitState = (playerState) => emit('infoDelivery', { playerState });
        window.emitAutoplayBlocked = () => emit('onAutoplayBlocked');
        addEventListener('message', (event) => {
          let item; try { item = JSON.parse(event.data); } catch { return; }
          if (item.event === 'listening') {
            window.listenMessages.push(item);
            // Ignore early handshakes to model a player that initializes after iframe load.
            if (window.listenMessages.length === 3) {
              ready = true;
              emit('onReady');
            }
          }
          if (item.event === 'command' && ready) {
            window.commands.push({ func: item.func, args: item.args });
            if (item.func === 'loadVideoById') {
              window.emitState(window.bufferNextPlay ? 3 : window.holdNextPlay ? 0 : 1);
              window.bufferNextPlay = false;
              window.holdNextPlay = false;
            }
          }
        });
      </script></body></html>` });
    });
    try {
      const projectId = await createProject(page, origin, "Saved range playback browser proof");
      const preview = page.locator("[data-footage-preview]");
      const iframe = preview.locator("[data-footage-player-mount] iframe");
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await expect.poll(() => page.locator(".footage-item--clip").count()).toBe(3);
      await page.getByRole("button", { name: "Choose footage: Public playback test" }).click();
      expect(externalRequests).toHaveLength(0);
      await expect.poll(() => iframe.count()).toBe(0);
      await expect.poll(() => preview.locator("[data-footage-preview-range]").textContent()).toBe("Saved range: 0.500–4.500 s");
      await preview.getByRole("button", { name: "Play saved range" }).click();
      await expect.poll(() => iframe.count()).toBe(1);
      // The iframe can exist before Chromium dispatches its navigation request.
      await expect.poll(() => externalRequests.length).toBe(1);
      const url = new URL(externalRequests[0]!.url);
      expect(url.pathname).toBe("/embed/p0W_cxbbTQA");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        enablejsapi: "1", playsinline: "1", widgetid: "1", origin,
      });
      expect(externalRequests[0]!.referer).toBe(`${origin}/`);
      expect(url.href).not.toContain(loggedClip.id);
      expect(url.href).not.toContain(loggedClip.selection.text);
      expect(await iframe.getAttribute("sandbox"))
        .toBe("allow-scripts allow-same-origin allow-presentation");
      expect(await iframe.getAttribute("referrerpolicy"))
        .toBe("strict-origin-when-cross-origin");
      const playerDocument = preview.frameLocator('iframe[title="YouTube saved-range preview"]').locator("html");
      const commands = () => playerDocument.evaluate(() =>
        (window as unknown as { commands: Array<{ func: string; args: unknown[] }> }).commands);
      const rangeLoads = async () => (await commands()).filter((entry) => entry.func === "loadVideoById");
      const loadRange = { func: "loadVideoById", args: [{ videoId: "p0W_cxbbTQA", startSeconds: 0.5, endSeconds: 4.5 }] };
      const status = preview.locator("[data-footage-player-status]");
      const emitState = (state: number) => playerDocument.evaluate((_, value) =>
        (window as unknown as { emitState: (playerState: number) => void }).emitState(value), state);
      await expect.poll(() => playerDocument.evaluate(() =>
        (window as unknown as { listenMessages: unknown[] }).listenMessages.slice(0, 3)))
        .toEqual(Array.from({ length: 3 }, () => ({ event: "listening", id: 1, channel: "widget" })));
      await expect.poll(rangeLoads).toEqual([loadRange]);
      await page.getByRole("button", { name: "Choose footage: Public playback test" }).click();
      expect(externalRequests).toHaveLength(1);
      await emitState(2);
      await expect.poll(() => status.textContent()).toBe("Paused.");
      await emitState(1);
      await preview.getByRole("button", { name: "Pause", exact: true }).click();
      await expect.poll(async () => (await commands()).some((entry) => entry.func === "pauseVideo")).toBe(true);
      await preview.getByRole("button", { name: "Resume", exact: true }).click();
      await expect.poll(async () => (await commands()).some((entry) => entry.func === "playVideo")).toBe(true);
      // The resumed range can finish without a new playing notification.
      await emitState(0);
      await expect.poll(() => status.textContent()).toBe("Saved range finished.");
      await playerDocument.evaluate(() => {
        (window as unknown as { holdNextPlay: boolean }).holdNextPlay = true;
      });
      await preview.getByRole("button", { name: "Replay from start" }).click();
      await expect.poll(rangeLoads).toEqual([loadRange, loadRange]);
      // A late ended event from the previous run must not finish a replay.
      expect(await status.textContent()).toBe("Starting saved range…");
      await emitState(1);
      await expect.poll(() => status.textContent()).toBe("Playing saved range…");
      await emitState(0);
      await expect.poll(() => status.textContent()).toBe("Saved range finished.");
      await preview.getByRole("button", { name: "Replay saved range" }).click();
      await expect.poll(rangeLoads).toEqual([loadRange, loadRange, loadRange]);
      await playerDocument.evaluate(() =>
        (window as unknown as { emitAutoplayBlocked: () => void }).emitAutoplayBlocked());
      await expect.poll(() => status.textContent()).toBe("Press Play inside the YouTube player.");
      await expect.poll(commands).toContainEqual({ ...loadRange, func: "cueVideoById" });
      await page.clock.fastForward(15_001);
      expect(await status.textContent()).toBe("Press Play inside the YouTube player.");
      await emitState(1);
      await expect.poll(() => status.textContent()).toBe("Playing saved range…");

      // A ready player that never starts must become retryable, even when
      // buffering notifications continue. A retry uses a fresh iframe.
      await playerDocument.evaluate(() => {
        (window as unknown as { bufferNextPlay: boolean }).bufferNextPlay = true;
      });
      await preview.getByRole("button", { name: "Replay from start" }).click();
      await expect.poll(rangeLoads).toEqual([loadRange, loadRange, loadRange, loadRange]);
      await emitState(3);
      await expect.poll(() => status.textContent()).toBe("Starting saved range…");
      await page.clock.fastForward(15_001);
      await expect.poll(() => status.textContent()).toContain("YouTube playback did not start");
      await expect.poll(() => iframe.count()).toBe(0);
      await preview.getByRole("button", { name: "Try playback again" }).click();
      await expect.poll(rangeLoads).toEqual([loadRange]);
      await expect.poll(() => status.textContent()).toBe("Playing saved range…");
      await page.clock.fastForward(15_001);
      expect(await status.textContent()).toBe("Playing saved range…");

      await page.evaluate(() => {
        (window as unknown as { oldFrame: HTMLIFrameElement | undefined }).oldFrame =
          document.querySelector<HTMLIFrameElement>('[data-footage-preview] [data-footage-player-mount] iframe') ?? undefined;
      });
      await page.getByRole("button", { name: "Preview footage: Second public playback" }).click();
      await expect.poll(() => iframe.count()).toBe(0);
      await expect.poll(() => preview.locator("[data-footage-preview-range]").textContent()).toBe("Saved range: 1.250–3.750 s");
      await expect.poll(() => page.locator("[data-footage-placement]").isHidden()).toBe(true);
      await preview.getByRole("button", { name: "Play saved range" }).click();
      await expect.poll(() => iframe.count()).toBe(1);
      await page.evaluate(() => {
        (window as unknown as { oldFrame?: HTMLIFrameElement }).oldFrame?.dispatchEvent(new Event("error"));
      });
      await expect.poll(() => iframe.count()).toBe(1);
      await expect.poll(() => externalRequests.length).toBe(3);
      expect(new URL(externalRequests[2]!.url).pathname).toBe("/embed/M7lc1UVf-VE");
      await expect.poll(() => status.textContent()).toBe("Playing saved range…");
      await playerDocument.evaluate(() => {
        (window as unknown as { bufferNextPlay: boolean }).bufferNextPlay = true;
      });
      await preview.getByRole("button", { name: "Replay from start" }).click();
      await expect.poll(() => status.textContent()).toBe("Starting saved range…");
      await preview.getByRole("button", { name: "Pause", exact: true }).click();
      await page.clock.fastForward(15_001);
      expect(await status.textContent()).toBe("Paused.");
      await preview.getByRole("button", { name: "Resume", exact: true }).click();
      await preview.getByRole("button", { name: "Close preview" }).click();
      await expect.poll(() => iframe.count()).toBe(0);
      await page.getByRole("button", { name: "Preview footage: Frozen research source" }).click();
      await expect.poll(() => preview.getByRole("button", { name: "Play saved range" }).isDisabled()).toBe(true);
      await expect.poll(() => preview.locator("[data-footage-player-status]").textContent()).toContain("Playback unavailable");
      await page.clock.fastForward(15_001);
      expect(await status.textContent()).toContain("Playback unavailable");
      expect(externalRequests).toHaveLength(3);
      await page.getByRole("button", { name: "Choose footage: Frozen research source" }).click();
      await expect.poll(() => page.getByRole("button", { name: "Place in script" }).isEnabled()).toBe(true);
      await page.getByRole("button", { name: "Close Library" }).click();
      await expect.poll(() => iframe.count()).toBe(0);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    } finally { await page.close(); }
  }, 90_000);

  // An opt-in external gate: no player mocking and no private Research source.
  // CI keeps the deterministic fixture above; locally run with VERA_LIVE_YOUTUBE=1.
  it.runIf(process.env.VERA_LIVE_YOUTUBE === "1")(
    "plays and replays the saved range in the real YouTube Chromium iframe (@slow external)", async () => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      const startSeconds = 5.375;
      const endSeconds = 9.625;
      const videoId = "M7lc1UVf-VE"; // The public sample from YouTube's IFrame API docs.
      const publicClip = { ...loggedClip, id: researchId(711003),
        video: { ...loggedClip.video, title: "YouTube IFrame API public sample",
          youtubeVideoId: videoId, canonicalUrl: `https://youtu.be/${videoId}` },
        selection: { ...loggedClip.selection, transcriptStartMs: 6000, transcriptEndMs: 9000,
          exportStartMs: startSeconds * 1000,
          exportEndMs: endSeconds * 1000 } };
      const secondClip = { ...publicClip, id: researchId(711004),
        video: { ...publicClip.video, title: "Second saved range" } };
      const missingId = "___________";
      const missingClip = { ...publicClip, id: researchId(711005),
        video: { ...publicClip.video, title: "Missing YouTube video",
          youtubeVideoId: missingId, canonicalUrl: `https://youtu.be/${missingId}` } };
      const otherProject = { id: researchId(711006), name: "Second browser test catalog" };
      const previousProjects = researchProjects;
      const previousClips = researchClips;
      researchProjects = [...researchProjects, otherProject];
      researchClips = [...researchClips, publicClip, secondClip, missingClip];

      const requests: string[] = [];
      const failures: string[] = [];
      const isProvider = (url: string) => /(^|\.)(youtube(-nocookie)?|googlevideo|ytimg)\.com$/u.test(new URL(url).hostname);
      page.on("request", (request) => {
        if (isProvider(request.url())) requests.push(new URL(request.url()).pathname);
      });
      page.on("requestfailed", (request) => {
        if (isProvider(request.url())) failures.push(`${new URL(request.url()).hostname}: ${request.failure()?.errorText}`);
      });
      const preview = page.locator("[data-footage-preview]");
      const status = preview.locator("[data-footage-player-status]");
      const iframe = preview.locator("iframe");
      const playerFrame = () => page.frames().find((frame) =>
        frame.url().startsWith(`https://www.youtube-nocookie.com/embed/${videoId}?`));
      const readMedia = async () => playerFrame()?.evaluate(() => {
        const video = document.querySelector("video.html5-main-video");
        return video instanceof HTMLVideoElement ?
          { seconds: video.currentTime, paused: video.paused, ready: video.readyState, seeking: video.seeking } : null;
      });
      const waitForMedia = async (paused: boolean, after = 0) => {
        let seconds = NaN;
        await expect.poll(async () => {
          const state = await readMedia();
          if (!state || state.paused !== paused || state.seeking || state.ready < 2 || state.seconds <= after) return false;
          seconds = state.seconds;
          return true;
        }, { timeout: 20_000, interval: 25 }).toBe(true);
        return seconds;
      };
      const assertStart = (seconds: number) => {
        expect(Math.abs(seconds - startSeconds)).toBeLessThan(0.25);
      };
      const waitForEnd = async () => {
        await expect.poll(() => status.textContent(), { timeout: 15_000 }).toBe("Saved range finished.");
        const seconds = await waitForMedia(true);
        expect(Math.abs(seconds - endSeconds)).toBeLessThan(0.15);
        return seconds;
      };
      const playSavedRange = page.getByRole("button", { name: "Play saved range" });
      const replaySavedRange = page.getByRole("button", { name: "Replay saved range" });
      const catalog = page.getByRole("combobox", { name: "Research project" });
      const expectTeardown = async () => {
        await expect.poll(() => iframe.count()).toBe(0);
        await expect.poll(playerFrame).toBeUndefined();
      };
      try {
        const projectId = await createProject(page, origin, "External public playback acceptance");
        await page.goto(`${origin}/classic?project=${projectId}`);
        await page.getByRole("button", { name: "Library", exact: true }).click();
        await catalog.selectOption(loggedClip.projectId);
        await page.getByRole("button", { name: "Preview footage: YouTube IFrame API public sample" }).click();
        expect(await preview.locator("[data-footage-preview-range]").textContent()).toBe("Saved range: 5.375–9.625 s");
        expect(await iframe.count()).toBe(0);
        expect(requests).toEqual([]);

        await playSavedRange.click();
        const first = await waitForMedia(false);
        console.info(`[live-youtube] start=${first.toFixed(6)}s`);
        assertStart(first);
        await expect.poll(() => status.textContent()).toBe("Playing saved range…");
        await waitForMedia(false, first + 0.2);
        await page.getByRole("button", { name: "Pause", exact: true }).click();
        const paused = await waitForMedia(true);
        expect(paused).toBeLessThan(endSeconds - 0.5);
        // Allow time for the clock to visibly advance if our Pause was ignored.
        await page.waitForTimeout(350);
        expect(await readMedia()).toMatchObject({ seconds: paused, paused: true });
        await page.getByRole("button", { name: "Resume", exact: true }).click();
        await waitForMedia(false, paused);
        const stopped = await waitForEnd();

        await replaySavedRange.click();
        const replayed = await waitForMedia(false);
        console.info(`[live-youtube] replay start=${replayed.toFixed(6)}s`);
        assertStart(replayed);
        const replayStopped = await waitForEnd();
        console.info(`[live-youtube] saved=${startSeconds}–${endSeconds}s, pause=${paused.toFixed(6)}s, ` +
          `stop=${stopped.toFixed(6)}s, replay stop=${replayStopped.toFixed(6)}s`);

        await replaySavedRange.click();
        await waitForMedia(false);
        await page.getByRole("button", { name: "Preview footage: Second saved range" }).click();
        await expectTeardown();
        await playSavedRange.click();
        await waitForMedia(false);
        await catalog.selectOption(otherProject.id);
        await expectTeardown();
        await catalog.selectOption(loggedClip.projectId);
        await page.getByRole("button", { name: "Preview footage: YouTube IFrame API public sample" }).click();
        await playSavedRange.click();
        await waitForMedia(false);
        await page.getByRole("button", { name: "Close preview" }).click();
        await expectTeardown();

        await page.getByRole("button", { name: "Choose footage: Missing YouTube video" }).click();
        await playSavedRange.click();
        await expect.poll(() => status.textContent(), { timeout: 20_000 }).toContain("removed or restricted");
        expect(await iframe.count()).toBe(0);
        await page.getByRole("button", { name: "Place in script", exact: true }).click();
        await expect.poll(async () => {
          const result = await appRequest(page, `/authoring/projects/${projectId}/document`);
          return (result.body as SavedDocument).document.activeDraft.blocks.some((item) =>
            item.type === "visual_only" && item.researchClip?.clipId === missingClip.id);
        }).toBe(true);
      } catch (error) {
        console.info(`[live-youtube] status=${await status.textContent()}, media=${JSON.stringify(await readMedia().catch(() => null))}, ` +
          `request failures=${JSON.stringify(failures.slice(0, 12))}`);
        throw error;
      } finally {
        researchProjects = previousProjects;
        researchClips = previousClips;
        await page.close();
      }
    }, 90_000);

  it("shows provider-denied playback without making insertion unavailable", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.route("**/authoring/research/**/clips", (route) => route.fulfill({ status: 200,
      contentType: "application/json", body: JSON.stringify({ clips: [{ ...loggedClip,
        video: { ...loggedClip.video, youtubeVideoId: "p0W_cxbbTQA" } }] }) }));
    await page.route("https://www.youtube-nocookie.com/**", (route) => route.fulfill({ status: 200,
      contentType: "text/html", body: `<!doctype html><script>
        addEventListener('message', (event) => {
          if (event.data.includes('listening')) parent.postMessage(JSON.stringify({ event: 'onError', info: 150 }), '*');
        });
      </script>` }));
    try {
      const projectId = await createProject(page, origin, "Restricted footage browser proof");
      const preview = page.locator("[data-footage-preview]");
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Choose footage: Frozen research source" }).click();
      await preview.getByRole("button", { name: "Play saved range" }).click();
      await expect.poll(() => preview.locator("[data-footage-player-status]").textContent()).toContain("removed or restricted");
      await expect.poll(() => preview.locator("[data-footage-player-mount] iframe").count()).toBe(0);
      await expect.poll(() => page.getByRole("button", { name: "Place in script" }).isEnabled()).toBe(true);
      await page.getByRole("button", { name: "Close Library" }).click();
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    } finally { await page.close(); }
  }, 90_000);

  it("opens word-selection quick footage, cancels by Escape, then inserts one selected-word picture", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1024, height: 768 });
    const projectId = await createProject(page, origin, "Research quick footage picker");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await selectText(editor, 0, 5);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Footage…" }).click();
    await expect.poll(() => page.getByRole("heading", { name: "Choose from Library" }).isVisible()).toBe(true);
    await page.getByRole("searchbox", { name: "Search Library" }).press("Escape");
    await expect.poll(() => editor.evaluate((node) => document.activeElement === node)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    await selectText(editor, 0, 5);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Footage…" }).click();
    await page.getByRole("button", { name: "Choose footage: Frozen research source" }).evaluate((node) => {
      // Two clicks before the queued server edit resolves must commit only once.
      node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await expect.poll(async () => {
      const row = await narrationRowFromApi(page, projectId, seeded.rowId);
      return row?.primaryVisualSequence?.slots.filter((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchClip?.clipId === loggedClip.id).length;
    }).toBe(1);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add footage"]);
    await page.getByRole("button", { name: "Undo Add footage" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual((seeded.document.activeDraft.blocks.find((row) => row.id === seeded.rowId) as
        Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }>).primaryVisualSequence);
    await page.close();
  }, 90_000);

  it("picks a kept Research still for selected words, fetches its thumbnail, and saves one adjustable image", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1024, height: 768 });
    const projectId = await createProject(page, origin, "Research still picker browser proof");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    let thumbnailRequests = 0;
    let thumbnailSession = "";
    page.on("request", (request) => {
      if (request.url().includes(`/stills/${loggedStill.itemId}/thumbnail?version=${loggedStill.itemVersion}`)) {
        thumbnailRequests += 1;
        thumbnailSession = request.headers()["x-vera-session"] ?? "";
      }
    });
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await selectText(editor, 0, 5);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Saved Research still…" }).click();
    await expect.poll(() => page.getByRole("heading", { name: "Choose saved Research still" }).isVisible()).toBe(true);
    await expect.poll(() => page.locator("[data-research-still-project]").inputValue())
      .toBe(loggedStill.researchProjectId);
    await expect.poll(() => page.getByRole("button", { name: `Choose saved Research still: ${loggedStill.title}` }).isVisible()).toBe(true);
    await expect.poll(() => page.locator(".research-still-item img").count()).toBe(1);
    expect(await page.locator(".research-still-item img").getAttribute("src")).toMatch(/^blob:/u);
    expect(thumbnailRequests).toBeGreaterThan(0);
    expect(thumbnailSession).toHaveLength(64);

    await page.getByRole("button", { name: `Choose saved Research still: ${loggedStill.title}` }).click();
    await expect.poll(() => page.locator("#undo-history li").allTextContents())
      .toEqual(["Add still"]);
    await expect.poll(async () => {
      const row = await narrationRowFromApi(page, projectId, seeded.rowId);
      const payload = row?.primaryVisualSequence?.slots.find((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId);
      return payload?.kind === "content" ? payload.payload : null;
    }).toMatchObject({
      pictureKind: "image", source: { kind: "media_reference" }, sourceUsage: null, audioPolicy: "mute",
      researchStill: loggedStill,
    });
    const placed = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!placed?.primaryVisualSequence) throw new Error("missing placed still sequence");
    const placedSlot = placed.primaryVisualSequence.slots.find((slot) => slot.kind === "content" &&
      slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId);
    if (placedSlot?.kind !== "content") throw new Error("missing placed still slot");
    expect(placedSlot.payload).not.toHaveProperty("displayName");
    expect(placedSlot.boundaryBefore).toEqual({ kind: "row_start" });
    const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
    const range = projectPrimarySequenceV2((saved.body as SavedDocument).document).rows
      .find((row) => row.blockId === seeded.rowId)?.brackets.find((bracket) => bracket.slotId === placedSlot.id);
    expect(range).toMatchObject({ startTokenIndex: 0, endTokenIndexExclusive: 1 });
    await page.getByRole("button", { name: "Undo Add still" }).click();
    const initial = seeded.document.activeDraft.blocks.find((row) => row.id === seeded.rowId);
    if (initial?.type !== "narration") throw new Error("missing seeded narration row");
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual(initial.primaryVisualSequence);

    await selectText(editor, 0, 5);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Saved Research still…" }).click();
    await page.getByRole("button", { name: `Choose saved Research still: ${loggedStill.title}` }).click();
    await expect.poll(async () => {
      const row = await narrationRowFromApi(page, projectId, seeded.rowId);
      return row?.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId);
    }).toBe(true);
    const savedBeforeReload = await narrationRowFromApi(page, projectId, seeded.rowId);

    await page.reload();
    const card = page.getByLabel(`Still image: ${loggedStill.title}`);
    await expect.poll(() => card.isVisible()).toBe(true);
    expect(await card.locator(".visual-card__source-state").textContent()).toContain(loggedStill.credit);
    expect(await card.locator(".visual-card__source-state").textContent()).toContain(loggedStill.provenance.kind);
    const reopened = await narrationRowFromApi(page, projectId, seeded.rowId);
    const reopenedSlot = reopened?.primaryVisualSequence?.slots.find((slot) => slot.kind === "content" &&
      slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId);
    expect(reopenedSlot).toBeDefined();
    expect(reopened?.primaryVisualSequence).toEqual(savedBeforeReload?.primaryVisualSequence);
    const credit = card.getByRole("checkbox", { name: "Show credit on screen" });
    expect(await credit.isChecked()).toBe(false);
    await credit.check();
    await expect.poll(async () => {
      const row = await narrationRowFromApi(page, projectId, seeded.rowId);
      const slot = row?.primaryVisualSequence?.slots.find((slot) => slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchStill);
      return slot?.kind === "content" ? slot.payload : null;
    }).toMatchObject({ showResearchStillCredit: true, researchStill: loggedStill });
    await page.reload();
    await expect.poll(() => credit.isChecked()).toBe(true);
    await credit.uncheck();
    await expect.poll(async () => {
      const row = await narrationRowFromApi(page, projectId, seeded.rowId);
      const slot = row?.primaryVisualSequence?.slots.find((slot) => slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchStill);
      return slot?.kind === "content" ? slot.payload : null;
    }).toMatchObject({ showResearchStillCredit: false, researchStill: loggedStill });
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#801 shows real host Audio Library pages, details and project changes at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      const previousProjects = researchProjects;
      const emptyProject = { id: randomUUID(), name: "Empty audio project" };
      audioEnabled = true;
      audioOffsets.length = 0;
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Audio Library proof");
        const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
        await saveDocumentFixture(page, projectId, seeded.document);
        await page.goto(`${origin}/classic?project=${projectId}`);
        const library = page.getByRole("button", { name: "Library", exact: true });
        const search = page.getByRole("searchbox", { name: "Search Library" });
        const kind = page.getByRole("button", { name: "Audio", exact: true });
        const card = (title: string) => page.getByRole("button", { name: `Inspect audio ${title}`, exact: true });
        const details = page.locator("[data-audio-selected]");
        const status = page.locator("[data-footage-status]");
        const choose = page.locator("[data-footage-project]");
        await library.click();
        await expect.poll(() => page.locator(".footage-item--still").count()).toBeGreaterThan(0);
        expect(await page.locator(".footage-item--clip").count()).toBeGreaterThan(0);
        expect(await page.locator(".footage-item--quote").count()).toBeGreaterThan(0);
        await kind.click();
        await search.fill("harbor interview");
        await expect.poll(() => status.textContent()).toContain("No matches in loaded audio");
        await page.getByRole("button", { name: "Search more audio" }).click();
        await card("Named interview").waitFor();
        expect(audioOffsets).toEqual([0, 12]);
        expect(await page.locator(".footage-item--audio").count()).toBe(1);
        await card("Named interview").focus();
        await page.keyboard.press("Enter");
        await expect.poll(() => details.textContent()).toContain("Audio · 0.100s – 2.450s · Available");
        expect(await details.textContent()).toContain("The saved harbor interview");
        expect(await details.textContent()).toContain("Place on current spoken words.");
        await page.keyboard.press("Escape");
        expect(await details.isVisible()).toBe(false);
        expect(await card("Named interview").evaluate((el) => el === document.activeElement)).toBe(true);
        await search.fill("");
        await expect.poll(() => page.locator(".footage-item--audio").count()).toBe(7);
        const list = page.locator("[data-footage-results]");
        for (const text of ["Relink required", "Unavailable"]) expect(await list.textContent()).toContain(text);
        expect(await list.textContent()).not.toMatch(/Sound effect ·|Ambience ·|Music ·|Speech ·|[Uu]nassigned/u);
        await card("Local original").click();
        await expect.poll(() => details.textContent()).toContain("Relink the original in Research before use.");
        await page.getByRole("button", { name: "Close audio details" }).click();
        audioStale = true;
        await card("Named interview").click();
        await expect.poll(() => details.textContent()).toContain("Saved audio changed or is unavailable");
        expect(await card("Named interview").count()).toBe(0);
        audioStale = false;
        // Reopen to pick up a newly visible project; selecting it must clear the prior catalog.
        researchProjects = [...previousProjects, emptyProject];
        await page.getByRole("button", { name: "Close Library" }).click();
        await library.click();
        await choose.selectOption(emptyProject.id);
        await expect.poll(() => status.textContent()).toContain("No saved audio in this Research project.");
        expect(await page.locator(".footage-item--audio").count()).toBe(0);
        expect(await details.isVisible()).toBe(false);
        await choose.selectOption(loggedClip.projectId);
        await page.getByRole("button", { name: "Load more audio" }).click();
        await card("Named interview").waitFor();
        researchVisible = false;
        await card("Named interview").click();
        await expect.poll(() => status.textContent()).toContain("Research access is unavailable");
        expect(await page.locator(".footage-item--audio").count()).toBe(0);
        expect(await details.isVisible()).toBe(false);
        expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe("alpha beta gamma delta");
      } finally {
        audioEnabled = false; audioStale = false; researchVisible = true; researchProjects = previousProjects;
        await page.close();
      }
    }, 90_000);

  async function prepareLibraryAudioFixture(projectId: string): Promise<string> {
    const mediaRoot = await realpath(await mkdtemp(join(directory, "audio-placement-")));
    const preparedInputs = join(mediaRoot, "prepared");
    await mkdir(preparedInputs);
    await writeFile(join(preparedInputs, "compiler-dependencies.json"), JSON.stringify({
      document: { projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
    }));
    const wav = Buffer.alloc(44 + 5 * 48_000 * 2);
    wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
    audioPlacementWav = wav;
    researchMedia = { projectId, mediaRoot, preparedInputs, cwd: REPOSITORY_ROOT,
      python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python") };
    await restartHostAndDatabase();
    return mediaRoot;
  }

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#1124 rebuilt Library places the saved audio roles and logs clip overlap at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        audioEnabled = true;
        await page.setViewportSize(viewport);
        // Keep a copy of the audio the page receives: a played body may be gone before the test can ask for it.
        await page.addInitScript(() => {
          const kept: Record<string, { status: number; base64: string }> = {}, original = globalThis.fetch;
          Object.assign(globalThis, { heardAudio: kept });
          globalThis.fetch = async (input, init) => {
            const response = await original(input, init);
            const kind = typeof init?.body === "string" ? /"kind":"(preview_row_audio_\w+)"/u.exec(init.body)?.[1] : undefined;
            if (kind) {
              const bytes = new Uint8Array(await response.clone().arrayBuffer());
              let text = "";
              for (const byte of bytes) text += String.fromCharCode(byte);
              kept[kind] = { status: response.status, base64: btoa(text) };
            }
            return response;
          };
        });
        const projectId = await createProject(page, origin, "Rebuilt S17 audio placement");
        const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
        // The appended generic visual-only fixture has no source-rate descriptor.
        // Use a single real narration row and exact contiguous word evidence instead.
        seeded.document.activeDraft.blocks = seeded.document.activeDraft.blocks.filter(block => block.id === seeded.rowId);
        await saveDocumentFixture(page, projectId, seeded.document);
        const mediaRoot = await realpath(await mkdtemp(join(directory, "audio-placement-")));
        const preparedInputs = join(mediaRoot, "prepared");
        await mkdir(preparedInputs);
        const wav = Buffer.alloc(44 + 5 * 48_000 * 2);
        wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
        wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
        wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
        // Nonzero PCM lets the preview prove compiler gain, not just a WAV header.
        for (let offset = 44; offset < wav.length; offset += 2) {
          wav.writeInt16LE(((offset - 44) / 2) % 100 < 50 ? 10000 : -10000, offset);
        }
        audioPlacementWav = wav;
        const narration = seeded.document.activeDraft.blocks[0];
        if (narration?.type !== "narration") throw new Error("Missing saved narration");
        const narrationPath = join(preparedInputs, "narration.wav");
        await execFile("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
          "-t", "1", "-c:a", "pcm_s16le", narrationPath]);
        const digest = (value: string | Buffer) => "sha256:" + createHash("sha256").update(value).digest("hex");
        const audioHash = digest(await readFile(narrationPath));
        const { dependencies } = JSON.parse(readFileSync(DOCUMENT_FIXTURE, "utf8")) as { dependencies: CompilerDependenciesV2 };
        const timing = dependencies.narrationTimingMaps[0]!;
        dependencies.document = { ...dependencies.document, projectId, documentId: seeded.document.id };
        const [firstTiming, ...remainingTimings] = narration.tokens.map((token, index) => ({
          tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
          startTime: index ? { ...{ ...sourceDurationV2(index, { numerator: 4, denominator: 1 }) } } : { numerator: 0, denominator: 1 },
          audibleEnd: { ...{ ...sourceDurationV2(index + 1, { numerator: 4, denominator: 1 }) } },
          endBasis: "evidenced_audible_end" as const,
        }));
        if (!firstTiming) throw new Error("Prepared narration requires at least one token");
        dependencies.narrationTimingMaps = [{ ...timing, blockId: narration.id, blockRevision: narration.version,
          textHash: digest(narration.text), audioHash,
          audio: { ...timing.audio!, audioHash, durationSamples: 48000 },
          tokens: [firstTiming, ...remainingTimings],
        }];
        await writeFile(join(preparedInputs, "script.json"), JSON.stringify(seeded.document));
        await writeFile(join(preparedInputs, "compiler-dependencies.json"), JSON.stringify(dependencies));
        await writeFile(join(preparedInputs, "media-paths.json"), JSON.stringify({ [`source:${timing.narrationAssetId}`]: narrationPath }));
        researchMedia = { projectId, mediaRoot, preparedInputs, cwd: REPOSITORY_ROOT,
          python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python") };
        await restartHostAndDatabase();
        await page.goto(origin + "/?project=" + projectId);
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        const editor = page.locator('[data-prose="' + seeded.rowId + '"]');
        const read = async () => (await appRequest(page, "/authoring/projects/" + projectId + "/document")).body as SavedDocument;
        const before = await read();
        const openPanel = page.locator("[data-z70-audio-editable]");
        const shot = async (name: string) => { if (process.env.VERA_S17_SHOTS) await page.screenshot({ path: join(process.env.VERA_S17_SHOTS, `${viewport.width}-${name}.png`) }); };
        // One word is enough, and nothing asks what kind of sound it is (#1194).
        page.on("dialog", dialog => { throw new Error("Placing a sound asked: " + dialog.message()); });
        for (const [title, role] of [["Door closing", "effects"], ["Quiet harbor", "ambience"],
          ["Named interview", "dialogue"], ["Theme music", "music"]] as const) {
          const count = (await read()).document.rowAudioSpans?.length ?? 0;
          const place = page.getByRole("button", { name: "Place " + title + " on selected words", exact: true });
          await place.waitFor();
          if (count === 0) { await place.scrollIntoViewIfNeeded(); await shot("library"); }
          await selectText(editor, role === "effects" ? 5 : 0, role === "effects" ? 5 : role === "music" ? 22 : 10);
          await place.click();
          await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(count + 1);
          const saved = await read();
          const cue = saved.document.rowAudioSpans?.at(-1);
          expect(cue?.role ?? "music").toBe(role);
          if (role === "effects") expect(cue?.timing?.timelineIn).toMatchObject({ anchor: { quotedWord: "alpha" } });
          if (role === "dialogue") {
            expect(cue?.settings.overlapPolicy).toBe("allow_overlap");
            expect(cue?.settings.narrationOverlapAcknowledged).toBeUndefined();
          }
          expect(saved.document.activeDraft).toEqual(before.document.activeDraft);
          // S17 r11: placing a sound opens Trim and timing for it.
          await expect.poll(() => openPanel.getAttribute("data-z70-dark-panel")).toBe(cue!.id);
          await openPanel.locator('[data-f="fclose"]').click();
          await openPanel.waitFor({ state: "detached" });
        }
        const labelled = await page.locator("[data-z71-library-audio]").innerText();
        expect(labelled).not.toMatch(/Sound effect|Ambience|Speech|Dialogue|Music\b(?<!Theme music)|Unassigned/u);
        const saved = await read();
        for (const cue of saved.document.rowAudioSpans ?? []) {
          const face = page.locator('[data-bed-face="' + cue.id + '"]');
          await face.click();
          const panel = page.locator('[data-z70-audio-editable][data-z70-dark-panel="' + cue.id + '"]');
          await panel.waitFor();
          await expect.poll(() => face.getAttribute("aria-expanded")).toBe("true");
          // Keyboard focus follows into the panel each time it opens; Escape closes it.
          await expect.poll(() => panel.locator("h3").evaluate(node => node === document.activeElement)).toBe(true);
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "detached" });
          await face.press("Enter");
          await expect.poll(() => panel.locator("h3").evaluate(node => node === document.activeElement)).toBe(true);
          // Nothing of the status bar can be hit anywhere under the open panel.
          expect(await panel.evaluate(el => {
            const box = el.getBoundingClientRect(), misses: string[] = [];
            for (let x = box.left + 3; x < box.right - 3; x += 12) for (let y = box.top + 3; y < box.bottom - 3; y += 6) {
              const hit = document.elementFromPoint(x, y);
              if (hit && !el.contains(hit)) misses.push(`${x},${y} ${hit.id || hit.tagName}`);
            }
            return misses;
          })).toEqual([]);
          const beforeLevel = (await read()).document.rowAudioSpans;
          const expectedLow = structuredClone(beforeLevel);
          const changed = expectedLow?.find(item => item.id === cue.id);
          if (!changed) throw new Error("Missing saved cue");
          changed.settings.level = "low";
          await panel.locator('[data-f="lvl-low"]').click();
          await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(expectedLow);
          await expect.poll(() => panel.locator('[data-f="lvl-low"]').getAttribute("aria-checked")).toBe("true");
          await panel.locator('[data-f="lvl-full"]').click();
          await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(beforeLevel);
          await page.locator("[data-undo]").click();
          await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(expectedLow);
          await page.locator("[data-undo]").click();
          await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(beforeLevel);
          // Remove, whatever the sound's label, and get it back exactly.
          await panel.locator('[data-f="tremove"]').click();
          await expect.poll(async () => (await read()).document.rowAudioSpans?.some(item => item.id === cue.id)).toBe(false);
          await panel.waitFor({ state: "detached" });
          await page.locator("[data-undo]").click();
          await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(beforeLevel);
        }
        const music = saved.document.rowAudioSpans?.find(cue => (cue.role ?? "music") === "music");
        if (!music) throw new Error("Missing legacy Music cue");
        const readCues = async () => (await read()).document.rowAudioSpans;
        const readMusic = async () => (await readCues())?.find(cue => cue.id === music.id);
        const musicFace = page.locator('[data-bed-face="' + music.id + '"]');
        const musicPanel = page.locator('[data-z70-audio-editable][data-z70-dark-panel="' + music.id + '"]');
        const field = (name: string) => musicPanel.locator('[data-f="' + name + '"]');
        const slow = { timeout: 30_000 };
        const enabled = (name: string) => expect.poll(() => field(name).isEnabled(), slow).toBe(true);
        const says = (name: string, words: string | RegExp) => expect.poll(() => field(name).innerText(), slow).toMatch(words);
        const undo = async (expected: Awaited<ReturnType<typeof readCues>>) => {
          await page.locator("[data-undo]").click();
          await expect.poll(readCues, slow).toEqual(expected);
        };
        const pins = async () => Object.keys((await readMusic())?.timing ?? {}).sort();
        await musicFace.click();
        const legacy = await readCues();
        expect((await readMusic())?.timing).toBeUndefined();
        // The fixture speaks four words in exactly one second at 24 fps, from a saved selection of 56 frames.
        await says("tsentence", "Plays from “alpha” to End of video, 1 s of audio from 0:00:00.");
        await says("tsrcid", /^Audio file · 0:02:08$/u);
        await shot("range");
        await enabled("modelink");
        await field("modelink").click();
        await expect.poll(pins, slow).toEqual(["sourceInFrame", "sourceOutFrame", "timelineIn"]);
        const fixed = await readCues();
        await says("fixedtag", "FIXED LENGTH");
        await says("tsentence", "Plays 0:00:00–0:01:00 (1 s) starting on “alpha”.");
        await shot("fixed");
        // Pin the end instead: VERA now works out where the sound starts.
        await enabled("sw-tOut");
        await field("sw-tOut").click();
        await expect.poll(pins, slow).toEqual(["sourceInFrame", "sourceOutFrame", "timelineOut"]);
        await undo(fixed);
        await enabled("modelink");
        await field("modelink").click();
        await expect.poll(pins, slow).toEqual(["sourceInFrame", "timelineIn", "timelineOut"]);
        const range = await readCues();
        await undo(fixed);
        await undo(legacy);
        await enabled("modelink");
        await field("modelink").click();
        await expect.poll(readCues, slow).toEqual(fixed);
        await enabled("modelink");
        await field("modelink").click();
        await expect.poll(readCues, slow).toEqual(range);
        // Set In at the playhead.
        await enabled("step-fwd");
        await field("goto-sIn").click();
        await field("step-fwd").click();
        await says("phlabel", "0:00:01");
        await field("set-in").click();
        await expect.poll(async () => (await readMusic())?.timing?.sourceInFrame, slow).toBe(1);
        const setIn = await readCues();
        // The other pin moves here; both ends are now set, so the panel offers to keep both.
        await enabled("hOut");
        await expect.poll(() => field("hOut").getAttribute("aria-label"), slow).toContain("0:01:01");
        await field("hOut").press("ArrowRight");
        await expect.poll(async () => (await readMusic())?.timing?.sourceOutFrame, slow).toBe(26);
        expect((await readMusic())?.timing?.sourceInFrame).toBeUndefined();
        await says("offer", /You set both source points, 0:00:01–0:01:02 \(1 s 1 f\)/u);
        const setOut = await readCues();
        await enabled("offer-fixed");
        await field("offer-fixed").click();
        await expect.poll(async () => { const t = (await readMusic())?.timing; return [t?.sourceInFrame, t?.sourceOutFrame, !!t?.timelineIn, !!t?.timelineOut]; }, slow)
          .toEqual([1, 26, true, false]);
        await says("tshort", "1 f is cut off after the video ends");
        await undo(setOut);
        await undo(setIn);
        await undo(range);
        // Drag the Source In handle: one drag is one save and one Undo.
        await enabled("hIn");
        const wave = (await field("wf").boundingBox())!, grip = (await field("hIn").boundingBox())!;
        await page.mouse.move(grip.x + 1, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(wave.x + wave.width / 2, grip.y + grip.height / 2, { steps: 5 });
        await page.mouse.up();
        await expect.poll(async () => (await readMusic())?.timing?.sourceInFrame, slow).toBe(28);
        await undo(range);
        // Pick another word for Script Out, first with the keyboard and then with the mouse.
        await enabled("pick-tOut");
        await field("pick-tOut").click();
        const bar = page.locator('[data-f="wpickbar"]');
        await bar.waitFor();
        await expect.poll(() => bar.innerText()).toContain("End of video");
        await page.keyboard.press("Escape");
        await bar.waitFor({ state: "detached" });
        expect(await musicPanel.count()).toBe(1);
        await field("pick-tOut").click();
        await bar.press("ArrowLeft");
        await expect.poll(() => bar.innerText()).toContain("“gamma”");
        // Both of the bar's buttons stay clear of the panel.
        for (const name of ["wpcancel", "wpok"]) await bar.locator(`[data-f="${name}"]`).click({ trial: true });
        await shot("pick");
        await bar.press("Enter");
        await says("tsentence", "Plays from “alpha” to after “gamma”, 18 f of audio from 0:00:00.");
        const toGamma = await readCues();
        expect((await readMusic())?.timing?.timelineOut).toMatchObject({ kind: "word", anchor: { quotedWord: "gamma", affinity: "after" } });
        await undo(range);
        // A late Source In runs out of file: the gap is named, and half of what plays limits the fades.
        await enabled("hIn");
        await field("fd-fade").fill("12");
        await field("fd-fade").press("Tab");
        await expect.poll(async () => (await readMusic())?.settings.fadeOutMs, slow).toBe(500);
        const longFade = await readCues();
        await enabled("zfit");
        await field("wf").click({ position: { x: wave.width * 0.9, y: 40 } });
        await field("set-in").click();
        await expect.poll(() => page.locator("body").innerText(), slow).toContain("Shorten the fades first");
        expect(await readCues()).toEqual(longFade);
        await undo(range);
        await enabled("zfit");
        await field("wf").click({ position: { x: wave.width * 0.9, y: 40 } });
        await field("set-in").click();
        await says("tshort", /19 f at the end has no audio/u);
        await shot("shortfall");
        await enabled("fd-fadeIn");
        await field("fd-fadeIn").fill("0");
        await field("fd-fadeIn").press("Tab");
        await expect.poll(async () => (await readMusic())?.settings.fadeInMs, slow).toBe(0);
        const short = await readCues();
        await enabled("fd-fadeIn");
        await field("fd-fadeIn").fill("3 s");
        await field("fd-fadeIn").press("Tab");
        // Held to half of the 5 frames that actually play.
        await expect.poll(async () => (await readMusic())?.settings.fadeInMs, slow).toBe(83);
        await undo(short);
        await page.locator("[data-undo]").click();
        await undo(range);
        // Independent fades, each its own Undo, typed in frames, seconds or both.
        await enabled("fd-fadeIn");
        await field("fd-fadeIn").fill("0.1 s");
        await field("fd-fadeIn").press("Tab");
        await expect.poll(async () => (await readMusic())?.settings.fadeInMs, slow).toBe(83);
        const withFade = await readCues();
        await expect.poll(() => field("fd-fadeIn").inputValue(), slow).toBe("2 f");
        await enabled("fd-fade");
        await field("fd-fade").fill("5 f");
        await field("fd-fade").press("Tab");
        await expect.poll(async () => (await readMusic())?.settings.fadeOutMs, slow).toBe(208);
        expect((await readMusic())?.settings.fadeInMs).toBe(83);
        await shot("fades");
        await undo(withFade);
        await undo(range);
        // The waveform is really drawn from the file, and zooms to single frames.
        await enabled("zin");
        const inked = () => field("wf").locator("canvas").evaluate(node => {
          const canvas = node as HTMLCanvasElement, data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
          let count = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i]! > 60) count++;
          return count / (data.length / 4);
        });
        await expect.poll(inked, slow).toBeGreaterThan(0.1);
        for (let i = 0; i < 3; i++) await field("zin").click();
        await says("zoomnote", "1 s shown · frame level");
        await field("zfit").click();
        await says("zoomnote", "Whole file");
        expect(toGamma).not.toEqual(range);
        await field("lvl-low").click();
        await expect.poll(async () => (await readMusic())?.settings.level).toBe("low");
        const lowCues = await readCues();
        await field("fclose").click();
        await expect.poll(() => musicFace.evaluate(node => node === document.activeElement)).toBe(true);
        await page.locator("[data-gear]").click();
        await page.locator('[data-set-sub="audio-low"]').click();
        const lowInput = page.getByRole("spinbutton", { name: "Low audio attenuation in dB" });
        await expect.poll(() => lowInput.isEnabled()).toBe(true);
        await lowInput.fill("-6");
        await lowInput.press("Enter");
        const settingsPath = "/authoring/projects/" + projectId + "/settings";
        await expect.poll(async () => {
          const result = await appRequest(page, settingsPath);
          return (result.body as { settings?: { rowAudioLowAttenuationDb?: number } }).settings?.rowAudioLowAttenuationDb;
        }).toBe(-6);
        await page.locator("[data-set-close]").click();
        await page.reload();
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        expect(await readCues()).toEqual(lowCues);
        await musicFace.click();
        await expect.poll(() => field("play").isEnabled(), { timeout: 30_000 }).toBe(true);
        const heard = async (kind: string, press: () => Promise<void>) => {
          await press();
          const read = () => page.evaluate(name => (globalThis as unknown as { heardAudio: Record<string, { status: number; base64: string }> }).heardAudio[name], kind);
          await expect.poll(async () => !!await read(), slow).toBe(true);
          const { status, base64 } = (await read())!;
          return { status, bytes: Buffer.from(base64, "base64") };
        };
        await field("goto-sIn").click();
        await field("step-fwd").click();
        const source = await heard("preview_row_audio_source", () => field("play").click());
        expect(source.status).toBe(200);
        const sourceBytes = source.bytes;
        expect(sourceBytes.toString("ascii", 0, 4)).toBe("RIFF");
        // Full source bypasses cue fades but uses the saved compiler level.
        expect((await readMusic())?.settings.gainDb).toBe(-12);
        const expectedGain = Math.round(10000 * 10 ** (-18 / 20));
        expect(Math.abs(sourceBytes.readInt16LE(44 + 2000))).toBeCloseTo(expectedGain, -1);
        await expect.poll(() => field("play").textContent()).toContain("Pause");
        // It plays on from the playhead at frame 1.
        await expect.poll(() => field("phlabel").innerText()).toMatch(/^0:0[0-4]:(?!00|01)\d\d$/u);
        await field("play").click();
        await field("loop").click();
        const played = await heard("preview_row_audio_range", () => field("prange").click());
        expect(played.status).toBe(200);
        expect(played.bytes.toString("ascii", 0, 4)).toBe("RIFF");
        expect(played.bytes.length).toBeLessThan(sourceBytes.length);
        await expect.poll(() => field("prange").textContent()).toContain("Stop");
        await field("prange").click();
        expect(await readCues()).toEqual(lowCues);
        await field("fclose").click();
        await page.locator("[data-gear]").click();
        await page.locator('[data-set-sub="audio-low"]').click();
        await expect.poll(() => lowInput.inputValue()).toBe("-6");
        await page.locator("[data-set-close]").click();
        const edited = await read();
        await page.reload();
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        expect((await read()).document).toEqual(edited.document);
        // An earlier speech sound whose overlap the writer confirmed, and a sound waiting in Stash.
        const earlier = structuredClone(edited.document);
        const speech = earlier.rowAudioSpans!.find(cue => cue.role === "dialogue")!;
        const harbor = earlier.rowAudioSpans!.find(cue => cue.role === "ambience")!;
        speech.settings = { gainDb: -6, narrationOverlapAcknowledged: true };
        earlier.rowAudioSpans = earlier.rowAudioSpans!.filter(cue => cue !== harbor);
        const stashed = { id: randomUUID(), kind: "audio" as const, role: "ambience" as const, source: harbor.source,
          sectionId: null, noteRowId: null };
        earlier.stashResearchItems = [stashed];
        await saveDocumentFixture(page, projectId, earlier);
        await page.reload();
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        const readSpeech = async () => (await readCues())?.find(cue => cue.id === speech.id);
        const speechPanel = page.locator('[data-z70-audio-editable][data-z70-dark-panel="' + speech.id + '"]');
        const part = (name: string) => speechPanel.locator('[data-f="' + name + '"]');
        const confirmedCues = await readCues();
        await page.locator('[data-bed-face="' + speech.id + '"]').click();
        await part("lvl-low").click();
        await expect.poll(async () => (await readSpeech())?.settings, slow).toEqual({ gainDb: -6, narrationOverlapAcknowledged: true, level: "low" });
        const quietCues = await readCues();
        await expect.poll(() => part("fd-fade").isEnabled(), slow).toBe(true);
        await part("fd-fade").fill("1");
        await part("fd-fade").press("Tab");
        await expect.poll(async () => (await readSpeech())?.settings.fadeOutMs, slow).toBe(41);
        const fadedCues = await readCues();
        await expect.poll(() => part("hIn").isEnabled(), slow).toBe(true);
        await part("hIn").press("ArrowRight");
        await expect.poll(async () => (await readSpeech())?.timing?.sourceInFrame, slow).toBe(1);
        // Every edit kept the writer's own confirmation and the saved label, and added no policy of its own.
        const kept = await readSpeech();
        expect([kept?.role, kept?.settings.narrationOverlapAcknowledged, kept?.settings.overlapPolicy, kept?.source])
          .toEqual(["dialogue", true, undefined, speech.source]);
        for (const expected of [fadedCues, quietCues, confirmedCues]) await undo(expected);
        await part("fclose").click();
        // Stash uses the same button and the same rules, and gives the item back on Undo.
        await page.getByRole("button", { name: /^Stash/u }).first().click();
        const card = page.locator('[data-z44-research-id="' + stashed.id + '"]');
        await card.waitFor();
        await shot("stash");
        await selectText(editor, 0, 10);
        await card.getByRole("button", { name: "Place on selected words", exact: true }).click();
        await expect.poll(async () => (await read()).document.stashResearchItems?.length ?? 0, slow).toBe(0);
        const fromStash = (await readCues())?.at(-1);
        expect(fromStash).toMatchObject({ role: "ambience", source: harbor.source });
        await expect.poll(() => openPanel.getAttribute("data-z70-dark-panel")).toBe(fromStash!.id);
        await undo(confirmedCues);
        expect((await read()).document.stashResearchItems).toEqual([stashed]);
        await saveDocumentFixture(page, projectId, edited.document);
        const worker = join(mediaRoot, "clip-audio-worker");
        await writeLoggedClipAudioWorker(worker);
        researchMedia = { ...researchMedia, python: worker, exportRoot: mediaRoot };
        await restartHostAndDatabase();
        await page.reload();
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        await page.getByRole("button", { name: /^Library/u }).first().click();
        const clip = page.getByRole("button", { name: "Place audio only", exact: true }).first();
        await clip.waitFor();
        // #963: exercise the actual rebuilt Library action, including its
        // status and the persisted document, before the ordinary success path.
        page.removeAllListeners("dialog");
        const preparePath = "**/authoring/research-clip-audio-prepare";
        const unchanged = await read();
        let insertRequests = 0;
        await page.route("**/authoring/research-clip-audio-insert", async route => {
          insertRequests++;
          await route.continue();
        });
        const refusals = [
          { status: 403, body: { error: "raw forbidden" }, message: "Permission to acquire logged clip audio was denied." },
          { status: 409, body: { error: "raw stale", code: "stale-selection" }, message: "The selected words changed. Choose the words again." },
          { status: 503, body: {}, message: "Logged clip audio is unavailable." },
        ];
        for (const refusal of refusals) {
          let prepares = 0;
          await page.route(preparePath, async route => {
            prepares++;
            await route.fulfill({ status: refusal.status, json: refusal.body });
          });
          try {
            await selectText(editor, 11, 22);
            page.once("dialog", dialog => void dialog.accept());
            await clip.click();
            await expect.poll(() => page.locator("[data-z71-placement-status]").textContent()).toBe(refusal.message);
            expect(prepares).toBe(1);
            expect(insertRequests).toBe(0);
            expect(await read()).toEqual(unchanged);
          } finally {
            await page.unroute(preparePath);
          }
        }
        await selectText(editor, 11, 22);
        // Only the right to use a logged clip is asked about.
        let asked = "";
        page.once("dialog", dialog => { asked = dialog.message(); void dialog.accept(); });
        await clip.click();
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(5);
        expect(asked).toContain("rights");
        await expect.poll(() => page.locator("[data-cmt-toast]").textContent()).toContain("Audio placed.");
        expect(insertRequests).toBe(1);
        const cue = (await read()).document.rowAudioSpans?.at(-1);
        expect(cue?.role).toBe("dialogue");
        expect(cue?.settings.overlapPolicy).toBe("allow_overlap");
        expect(cue?.settings.narrationOverlapAcknowledged).toBeUndefined();
        expect(cue?.timing?.sourceOutFrame).toBeUndefined();
        await page.locator("[data-undo]").click();
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(4);
      } finally {
        audioEnabled = false; audioStale = false; audioPlacementWav = undefined; researchMedia = undefined;
        await restartHostAndDatabase();
        await page.close();
      }
    }, 240_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#804 places named and per-use audio with keyboard and selection, and undoes one use at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        audioEnabled = true;
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Mixed Audio placement");
        const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
        await saveDocumentFixture(page, projectId, seeded.document);
        const mediaRoot = await prepareLibraryAudioFixture(projectId);
        if (!researchMedia) throw new Error("missing prepared Library audio fixture");
        await page.goto(`${origin}/classic?project=${projectId}`);
        const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
        const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const before = await read();
        const open = async (title: string, useLibraryButton = false) => {
          await selectText(editor, 0, 10);
          if (useLibraryButton) {
            await page.getByRole("button", { name: "Library", exact: true }).click();
          } else {
            await page.keyboard.press("Control+Shift+F");
          }
          await page.getByRole("button", { name: "Audio", exact: true }).click();
          await page.getByRole("button", { name: /(?:Load|Search) more audio/ }).click();
          await page.getByRole("button", { name: `Inspect audio ${title}`, exact: true }).click();
          return page.getByRole("button", { name: "Place audio", exact: true });
        };
        for (const [title, role] of [["Door closing", "effects"], ["Quiet harbor", "ambience"], ["Named interview", "dialogue"]] as const) {
          const count = (await read()).document.rowAudioSpans?.length ?? 0;
          const place = await open(title);
          await place.press("Enter");
          await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(count + 1);
          const saved = await read();
          const occurrence = saved.document.rowAudioSpans!.at(-1)!;
          expect(occurrence.role).toBe(role);
          const label = `Sound: ${title} at “alpha”${role === "effects" ? "" : " to “beta”"}`;
          const panel = page.locator(`[data-audio-occurrence="${occurrence.id}"]`);
          await expect.poll(() => panel.locator("strong").textContent()).toBe(label);
          const startMarker = page.locator(`[data-audio-cue="${occurrence.id}"][data-audio-endpoint="timelineIn"]`);
          await expect.poll(() => startMarker.getAttribute("aria-label"))
            .toBe(label + " starts at before “alpha” in “alpha … delta”");
          if (role !== "effects") {
            const endMarker = page.locator(`[data-audio-cue="${occurrence.id}"][data-audio-endpoint="timelineOut"]`);
            await expect.poll(() => endMarker.getAttribute("aria-label"))
              .toBe(label + " ends at after “beta” in “alpha … delta”");
          }
          expect(saved.document.activeDraft).toEqual(before.document.activeDraft);
        }
        // #1071: Place on a role-less Library file opens no role chooser; it
        // places one Music cue at once (row-audio-single-cue.md, package 1).
        await page.evaluate(() => {
          const counter = window as unknown as { roleChooserCalls: number };
          counter.roleChooserCalls = 0;
          const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal")!.value as (this: HTMLDialogElement) => void;
          HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
            if (/audio role/i.test(this.getAttribute("aria-label") ?? "")) counter.roleChooserCalls += 1;
            return showModal.call(this);
          };
        });
        const chooserCalls = () => page.evaluate(() => (window as unknown as { roleChooserCalls: number }).roleChooserCalls);
        const prior = await read();
        const stale = await open("Unsorted audio");
        await stale.waitFor();
        expect(await page.locator("#footage-panel").textContent()).toContain("Place on current spoken words.");
        expect(await page.locator("#footage-panel").textContent()).not.toContain("Choose a role");
        audioStale = true;
        // The stale request must reach the host and be refused there; a Place
        // that exits before enqueueing cannot satisfy this.
        const staleResponse = page.waitForResponse(response =>
          response.url().includes("research-audio-prepare") && response.request().method() === "POST");
        await stale.click();
        const staleReply = await staleResponse;
        expect(staleReply.status()).toBe(409);
        await expect.poll(() => page.locator("#footage-panel").isVisible()).toBe(false);
        expect(await read()).toEqual(prior);
        audioStale = false;
        await (await open("Unsorted audio")).click();
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(4);
        const removed = (await read()).document.rowAudioSpans!.at(-1)!;
        // No saved role: rowAudioRoleV2 reads it as Music (create_row_audio_span).
        expect(Object.hasOwn(removed, "role")).toBe(false);
        expect(removed.source).toMatchObject({ researchSelection: { title: "Unsorted audio" } });
        expect(await chooserCalls()).toBe(0);
        expect(await page.getByRole("dialog", { name: "Choose audio role for this use" }).count()).toBe(0);
        await page.getByRole("button", { name: "Undo Place Research audio" }).click();
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(3);
        await page.reload();
        await editor.waitFor();
        expect((await read()).document.rowAudioSpans).toEqual(prior.document.rowAudioSpans);
        await (await open("Unsorted audio", true)).press("Enter");
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(4);
        const restored = (await read()).document.rowAudioSpans!.at(-1)!;
        // Pointer and keyboard placement save the same row endpoints.
        expect(removed.startRowId).toBe(seeded.rowId);
        expect(restored).toMatchObject({ source: removed.source,
          startRowId: removed.startRowId, endRowId: removed.endRowId });
        expect(Object.hasOwn(restored, "role")).toBe(false);
        expect(await page.getByRole("dialog", { name: "Choose audio role for this use" }).count()).toBe(0);
        // #1194: the same file again, over the sound already there, is placed the same way.
        await (await open("Unsorted audio", true)).press("Enter");
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(5);
        const over = (await read()).document.rowAudioSpans!.at(-1)!;
        expect({ ...over, id: restored.id }).toEqual(restored);
        await page.getByRole("button", { name: "Undo Place Research audio" }).click();
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(4);
        // Full is the default level. Low is saved, survives reload, and Full clears it.
        await (await open("Door closing", true)).press("Enter");
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(5);
        const placed = (await read()).document.rowAudioSpans!.at(-1)!;
        const level = page.locator(`[data-audio-occurrence="${placed.id}"]`).getByRole("group", { name: "Audio level" });
        const savedLevel = async () => (await read()).document.rowAudioSpans?.find(span => span.id === placed.id)?.settings;
        await expect.poll(() => level.getByRole("radio").evaluateAll(all => all.map(radio => (radio as HTMLInputElement).value))).toEqual(["full", "low"]);
        expect(await level.getByRole("radio", { name: "Full" }).isChecked()).toBe(true);
        await level.getByRole("radio", { name: "Low" }).check();
        await expect.poll(savedLevel).toEqual({ ...placed.settings, level: "low" });
        await page.reload();
        await editor.waitFor();
        await expect.poll(() => level.getByRole("radio", { name: "Low" }).isChecked()).toBe(true);
        await level.getByRole("radio", { name: "Full" }).check();
        await expect.poll(savedLevel).toEqual(placed.settings);
        // No screen names a type of sound.
        expect(await page.locator("#script-rows").textContent()).not.toMatch(/Sound effect|Ambience|Dialogue|Speech|Music/u);
        const worker = join(mediaRoot, "clip-audio-worker");
        await writeLoggedClipAudioWorker(worker);
        researchMedia = { ...researchMedia, python: worker, exportRoot: mediaRoot };
        await restartHostAndDatabase();
        await page.reload();
        const beforeClip = await read();
        const library = page.locator("#footage-panel");
        const saveStatus = page.locator("#save-status");
        const placeClip = page.getByRole("button", { name: /^Place audio only:/u });
        const row = beforeClip.document.activeDraft.blocks.find(block => block.id === seeded.rowId);
        if (row?.type !== "narration") throw new Error("Expected a narration row");
        const preparePath = "**/authoring/research-clip-audio-prepare";
        const prepareResponse = () => page.waitForResponse(response =>
          response.url().endsWith("/research-clip-audio-prepare") && response.request().method() === "POST");
        await selectText(editor, 0, 10);
        await page.keyboard.press("Control+Shift+F");
        page.once("dialog", dialog => void dialog.dismiss());
        await placeClip.press("Enter");
        await expect.poll(() => saveStatus.textContent()).toContain("Logged clip audio placement cancelled.");
        expect(await library.isVisible()).toBe(true);
        expect(await read()).toEqual(beforeClip);
        await writeLoggedClipAudioWorker(worker, 4);
        await selectText(editor, 11, 22);
        const unavailable = prepareResponse();
        page.once("dialog", dialog => void dialog.accept());
        await placeClip.click();
        const refused = await unavailable;
        expect(refused.status()).toBe(422);
        expect(refused.request().postDataJSON()).toMatchObject({
          placement: { startTokenId: row.tokens[2]!.id, endTokenId: row.tokens[3]!.id },
        });
        const { error } = await refused.json() as { error?: string };
        expect(error).toContain("the saved source window could not be verified");
        await expect.poll(() => saveStatus.textContent()).toContain("the saved source window could not be verified");
        expect(await library.isVisible()).toBe(true);
        expect(await read()).toEqual(beforeClip);
        await page.route(preparePath, route => route.fulfill({
          status: 409, json: { code: "stale-selection", error: "The selected words changed." },
        }), { times: 1 });
        await selectText(editor, 6, 16);
        const staleSelection = prepareResponse();
        page.once("dialog", dialog => void dialog.accept());
        await placeClip.press("Enter");
        expect((await staleSelection).request().postDataJSON()).toMatchObject({
          placement: { startTokenId: row.tokens[1]!.id, endTokenId: row.tokens[2]!.id },
        });
        await expect.poll(() => saveStatus.textContent()).toContain("The selected words changed. Choose the words again.");
        expect(await library.isVisible()).toBe(true);
        expect(await read()).toEqual(beforeClip);
        await writeLoggedClipAudioWorker(worker);
        await selectText(editor, 11, 22);
        // The subsequent save can replace the success text before the document read returns.
        const successStatus = await saveStatus.evaluateHandle(element => {
          const status = { reported: false };
          const observer = new MutationObserver(records => {
            status.reported = records.some(record => [...record.addedNodes]
              .some(node => node.textContent === "Logged clip audio added without picture."));
            if (status.reported) observer.disconnect();
          });
          observer.observe(element, { childList: true });
          return status;
        });
        let message = "";
        page.once("dialog", dialog => { message = dialog.message(); void dialog.accept(); });
        await placeClip.press("Enter");
        await expect.poll(() => successStatus.evaluate(status => status.reported)).toBe(true);
        expect(message).toContain("over the selected narration");
        await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(6);
        await expect.poll(() => library.isVisible()).toBe(false);
        expect((await read()).document.rowAudioSpans?.at(-1)).toMatchObject({
          role: "dialogue", source: { researchClipAudio: { snapshot: { clipId: loggedClip.id, clipVersion: loggedClip.version } } },
          timing: { timelineIn: { anchor: { tokenId: row.tokens[2]!.id } },
            timelineOut: { anchor: { tokenId: row.tokens[3]!.id } } },
        });
        expect((await read()).document.activeDraft).toEqual(before.document.activeDraft);
      } finally {
        audioEnabled = false; audioStale = false; audioPlacementWav = undefined; researchMedia = undefined;
        await restartHostAndDatabase();
        await page.close();
      }
    }, 120_000);

  it.each([
    { width: 1280, height: 800, endpoint: "word" },
    { width: 1024, height: 768, endpoint: "word" },
    { width: 1280, height: 800, endpoint: "visual edge" },
    { width: 1024, height: 768, endpoint: "visual edge" },
  ])("#1188/#1194 places unlabelled audio inside a moved bed ($endpoint, $width x $height)", async ({ width, height, endpoint }) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      audioEnabled = true;
      await page.setViewportSize({ width, height });
      const projectId = await createProject(page, origin, "Extended Music placement");
      const seeded = multiNarrationDocumentFixture(projectId,
        ["alpha beta gamma delta", "middle words are spoken", "word endpoint is here", "outside bed stays free"]);
      const rows = seeded.rowIds.map(id => {
        const row = seeded.document.activeDraft.blocks.find(block => block.id === id);
        if (row?.type !== "narration") throw new Error("missing narration fixture");
        return row;
      });
      const [first, middle, wordEnd, free] = rows;
      if (!first || !middle || !wordEnd || !free) throw new Error("missing extended bed rows");
      const hold = seeded.document.activeDraft.blocks.find(row => row.type === "visual_only");
      if (!hold) throw new Error("missing visual-only endpoint");
      delete hold.additionalVisuals;
      hold.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 4000 };
      seeded.document.activeDraft.blocks = [first, middle, wordEnd, hold, free];
      await saveDocumentFixture(page, projectId, seeded.document);
      await prepareLibraryAudioFixture(projectId);
      const read = async () => {
        const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
        expect(response.status).toBe(200);
        return response.body as SavedDocument;
      };
      const editor = (row: typeof first) => page.locator(`[data-row-id="${row.id}"] [data-narration-editor]`);
      const pin = (row: typeof first, index: number, affinity: "before" | "after") => ({
        kind: "word" as const, anchor: { blockId: row.id, tokenId: row.tokens[index]!.id,
          quotedWord: row.tokens[index]!.value, affinity, anchorVersion: row.version },
      });
      const selectedTiming = (row: typeof first) => ({
        sourceInFrame: 0,
        timelineIn: { kind: "row_edge" as const, blockId: row.id, edge: "start" as const },
        timelineOut: pin(row, 1, "after"),
      });
      // Count even a chooser that opens and closes before saving, including after reload.
      await page.addInitScript(() => {
        const counter = window as unknown as { roleChooserCalls: number };
        counter.roleChooserCalls = 0;
        const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal")!.value as (this: HTMLDialogElement) => void;
        HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
          if (/audio role/i.test(this.getAttribute("aria-label") ?? "")) counter.roleChooserCalls++;
          return showModal.call(this);
        };
      });
      await page.goto(`${origin}/classic?project=${projectId}`);
      const place = async (row: typeof first) => {
        const before = await read();
        await selectText(editor(row), 0, row.tokens[1]!.endOffset);
        await page.getByRole("button", { name: "Library", exact: true }).click();
        await page.getByRole("button", { name: "Audio", exact: true }).click();
        await page.getByRole("button", { name: /(?:Load|Search) more audio/ }).click();
        await page.getByRole("button", { name: "Inspect audio Unsorted audio", exact: true }).click();
        const response = page.waitForResponse(reply =>
          reply.url().includes("research-audio-insert") && reply.request().method() === "POST");
        await page.getByRole("button", { name: "Place audio", exact: true }).click();
        const reply = await response;
        expect(reply.status()).toBe(200);
        const result = await reply.json() as { ok: boolean; document: ScriptDocumentV2 };
        expect(result.ok, JSON.stringify(result)).toBe(true);
        const cueId = (reply.request().postDataJSON() as { cueId: string }).cueId;
        expect(result.document.rowAudioSpans).toHaveLength((before.document.rowAudioSpans?.length ?? 0) + 1);
        const cue = result.document.rowAudioSpans!.at(-1)!;
        expect(cue.id).toBe(cueId);
        expect(result.document.rowAudioSpans!.slice(0, -1)).toEqual(before.document.rowAudioSpans ?? []);
        expect(result.document.activeDraft).toEqual(before.document.activeDraft);
        await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(result.document.rowAudioSpans);
        await expect.poll(() => page.locator("#footage-panel").isVisible()).toBe(false);
        expect(await page.evaluate(() => (window as unknown as { roleChooserCalls: number }).roleChooserCalls)).toBe(0);
        expect(await page.getByRole("dialog", { name: "Choose audio role for this use" }).count()).toBe(0);
        return cue;
      };
      const original = await place(first);
      expect(Object.hasOwn(original, "role")).toBe(false);
      expect(original).toMatchObject({ startRowId: first.id, endRowId: first.id,
        source: { researchSelection: { title: "Unsorted audio", startMs: 100, endMs: 2450 } } });
      expect(original.timing).toEqual(selectedTiming(first));
      const point = endpoint === "word" ? pin(wordEnd, 0, "after")
        : { kind: "row_edge" as const, blockId: hold.id, edge: "start" as const };
      const beforeMove = await read();
      const response = await appRequest(page, "/authoring/command", "POST", {
        document: beforeMove.document, expectedRowEditRevision: beforeMove.document.rowEditRevision ?? 0,
        command: { kind: "move_music_cue_endpoint", cueId: original.id,
          endpoint: "timelineOut", expectedRevision: beforeMove.document.rowEditRevision ?? 0, point },
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const moved = response.body as { ok: boolean; document: ScriptDocumentV2 };
      expect(moved.ok, JSON.stringify(moved)).toBe(true);
      const extended = { ...original, timing: { ...selectedTiming(first), timelineOut: point } };
      expect(moved.document.rowAudioSpans).toEqual([extended]);
      await saveDocumentFixture(page, projectId, moved.document);
      await page.reload();
      await editor(first).waitFor();
      expect((await read()).document.rowAudioSpans).toEqual([extended]);

      const overlapping = await place(middle);
      expect(overlapping).toEqual({ id: overlapping.id, startRowId: middle.id, endRowId: middle.id,
        source: original.source, settings: { gainDb: -12 }, timing: selectedTiming(middle) });
      expect((await read()).document.rowAudioSpans).toEqual([extended, overlapping]);
      await page.getByRole("button", { name: "Undo Place Research audio" }).click();
      await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual([extended]);
      await page.reload();
      await editor(middle).waitFor();
      expect((await read()).document.rowAudioSpans).toEqual([extended]);
      const again = await place(middle);
      expect(again).toEqual({ ...overlapping, id: again.id });
      await page.reload();
      await editor(middle).waitFor();
      expect((await read()).document.rowAudioSpans).toEqual([extended, again]);

      const freeCue = await place(free);
      expect(freeCue).toEqual({ id: freeCue.id, startRowId: free.id, endRowId: free.id,
        source: original.source, settings: { gainDb: -12 }, timing: selectedTiming(free) });
      expect((await read()).document.rowAudioSpans).toEqual([extended, again, freeCue]);
      await page.getByRole("button", { name: "Undo Place Research audio" }).click();
      await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual([extended, again]);
      await page.reload();
      await editor(free).waitFor();
      expect((await read()).document.rowAudioSpans).toEqual([extended, again]);
    } finally {
      audioEnabled = false; audioStale = false; audioPlacementWav = undefined; researchMedia = undefined;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 120_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#760 Stash audio capture, owner, placement, refusal and Undo at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        audioEnabled = true;
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Audio Stash placement");
        const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
        const sectionId = randomUUID();
        const sectioned = applyRowEditV2(seeded.document, seeded.document.rowEditRevision ?? 0, {
          kind: "create_stash_section", sectionId, title: "Audio ideas",
        });
        expect(sectioned.ok).toBe(true);
        await saveDocumentFixture(page, projectId, sectioned.document);
        const mediaRoot = await realpath(await mkdtemp(join(directory, "audio-placement-")));
        const preparedInputs = join(mediaRoot, "prepared");
        await mkdir(preparedInputs);
        await writeFile(join(preparedInputs, "compiler-dependencies.json"), JSON.stringify({
          document: { projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
        }));
        const wav = Buffer.alloc(44 + 5 * 48_000 * 2);
        wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
        wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
        wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
        audioPlacementWav = wav;
        researchMedia = { projectId, mediaRoot, preparedInputs, cwd: REPOSITORY_ROOT,
          python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python") };
        await restartHostAndDatabase();
        await page.goto(`${origin}/classic?project=${projectId}`);
        const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
        const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const savedItems = async () => (await read()).document.stashResearchItems ?? [];
        const history = () => page.locator("#undo-history li").allTextContents();
        const openStash = () => page.getByRole("button", { name: "Stash", exact: true }).click();
        const closeLibrary = () => page.getByRole("button", { name: "Close Library" }).click();
        await editor.waitFor();
        await openStash();
        await page.locator("#stash-section").selectOption(sectionId);
        await page.locator("#stash-note").fill("Audio note");
        await page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true }).click();
        await expect.poll(async () => (await read()).document.stashOutline?.length).toBe(1);
        const noteId = (await read()).document.stashOutline![0]!.rowId;
        const section = page.locator(`[data-stash-section="${sectionId}"]`);
        const note = section.locator("[data-stash-research-note]");
        const openAudio = async (title: string) => {
          await note.getByRole("button", { name: "Add audio from Library" }).click();
          await page.getByRole("button", { name: /(?:Load|Search) more audio/ }).click();
          const item = page.getByRole("button", { name: `Inspect audio ${title}`, exact: true });
          await item.waitFor();
          return item;
        };
        const before = (await read()).document;
        for (const [title, role] of [["Door closing", "effects"], ["Quiet harbor", "ambience"], ["Named interview", "dialogue"], ["Theme music", "music"], ["Unsorted audio", "music"]] as const) {
          const prior = await savedItems();
          const undoBefore = await history();
          const item = await openAudio(title);
          if (title === "Door closing") {
            await item.dragTo(note.locator("span").first());
          } else {
            await item.click();
            await page.getByRole("button", { name: "Add audio to Stash", exact: true }).press("Enter");
          }
          await expect.poll(async () => (await savedItems()).length).toBe(prior.length + 1);
          const captured = (await savedItems()).at(-1)!;
          expect(captured).toMatchObject({ kind: "audio", role, sectionId, noteRowId: noteId, source: { researchSelection: { title } } });
          await expect.poll(history).toEqual(["Add Research item to Stash", ...undoBefore].slice(0, 10));
          expect((await read()).document.rowAudioSpans ?? []).toEqual([]);
          await closeLibrary();
        }
        // Capture the logged cut as audio only through the same note picker.
        const worker = join(mediaRoot, "clip-audio-worker");
        await writeLoggedClipAudioWorker(worker);
        researchMedia = { ...researchMedia, python: worker, exportRoot: mediaRoot };
        await restartHostAndDatabase();
        await page.reload();
        await editor.waitFor();
        await openStash();
        await note.getByRole("button", { name: "Add audio from Library" }).click();
        await page.getByRole("button", { name: "Footage", exact: true }).click();
        const clip = page.getByRole("button", { name: /^Add audio only to Stash:/u });
        const beforeClip = await savedItems();
        page.once("dialog", dialog => void dialog.dismiss());
        await clip.press("Enter");
        expect(await savedItems()).toEqual(beforeClip);
        page.once("dialog", dialog => void dialog.accept());
        await clip.press("Enter");
        await expect.poll(async () => (await savedItems()).length).toBe(6);
        const clipItem = (await savedItems()).at(-1)!;
        expect(clipItem).toMatchObject({ kind: "audio", role: "dialogue", sectionId, noteRowId: noteId,
          source: { researchClipAudio: { snapshot: { clipId: loggedClip.id, clipVersion: loggedClip.version } } } });
        await expect.poll(history).toEqual(["Add Research item to Stash"]);
        await closeLibrary();
        await page.getByRole("button", { name: "Undo Add Research item to Stash" }).click();
        await expect.poll(savedItems).toEqual(beforeClip);
        // Re-capture by keyboard and prove reload retains exact prepared pins.
        await note.getByRole("button", { name: "Add audio from Library" }).click();
        await page.getByRole("button", { name: "Footage", exact: true }).click();
        page.once("dialog", dialog => void dialog.accept());
        await clip.press("Enter");
        await expect.poll(async () => (await savedItems()).length).toBe(6);
        await closeLibrary();
        const retained = await savedItems();
        await page.reload();
        await editor.waitFor();
        await openStash();
        await expect.poll(() => note.locator("[data-stash-research-kind='audio']").count()).toBe(6);
        expect(await savedItems()).toEqual(retained);
        const card = (id: string) => page.locator(`[data-stash-research-id="${id}"]`);
        for (const item of retained) {
          const beforeMove = await savedItems();
          await card(item.id).getByRole("button", { name: "Detach Research item" }).click();
          await expect.poll(async () => (await savedItems()).find(saved => saved.id === item.id)?.noteRowId).toBeNull();
          await page.getByRole("button", { name: "Undo Organize saved Research item" }).click();
          await expect.poll(savedItems).toEqual(beforeMove);
          await card(item.id).getByRole("button", { name: "Detach Research item" }).click();
          await expect.poll(async () => (await savedItems()).find(saved => saved.id === item.id)?.noteRowId).toBeNull();
          const detached = await savedItems();
          await card(item.id).getByLabel("Attach Research item to note").selectOption(noteId);
          await card(item.id).getByRole("button", { name: "Attach to note" }).click();
          await expect.poll(async () => (await savedItems()).find(saved => saved.id === item.id)?.noteRowId).toBe(noteId);
          await page.getByRole("button", { name: "Undo Organize saved Research item" }).click();
          await expect.poll(savedItems).toEqual(detached);
          await card(item.id).getByLabel("Attach Research item to note").selectOption(noteId);
          await card(item.id).getByRole("button", { name: "Attach to note" }).click();
          await expect.poll(async () => (await savedItems()).find(saved => saved.id === item.id)?.noteRowId).toBe(noteId);
        }
        // Clip worker refuses preparation: the exact saved item, owner and Undo survive.
        const savedClip = retained.at(-1)!;
        const refused = await read();
        const undoBeforeRefusal = await history();
        await writeLoggedClipAudioWorker(worker, 4);
        await selectText(editor, 0, 10);
        page.once("dialog", dialog => void dialog.accept());
        await card(savedClip.id).getByRole("button", { name: "Place at selected words or caret" }).click();
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("the saved source window could not be verified");
        expect(await read()).toEqual(refused);
        expect(await history()).toEqual(undoBeforeRefusal);
        await writeLoggedClipAudioWorker(worker);
        // Prove clip placement and one Undo while the cut-backed worker is active.
        const place = async (item: NonNullable<ScriptDocumentV2["stashResearchItems"]>[number], drag = false) => {
          if (item.kind !== "audio") throw new Error("Missing saved audio");
          await selectText(editor, 0, 10);
          if (item.source.researchClipAudio) page.once("dialog", dialog => void dialog.accept());
          if (drag) await card(item.id).locator("strong").dragTo(editor, { targetPosition: await textCharacterPosition(editor, 2) });
          else await card(item.id).getByRole("button", { name: "Place at selected words or caret" }).click();
          await expect.poll(async () => (await savedItems()).some(saved => saved.id === item.id)).toBe(false);
          const placed = (await read()).document.rowAudioSpans?.at(-1);
          // Named Music keeps the existing legacy music-span representation.
          expect(placed?.role ?? "music").toBe(item.role);
          expect(placed?.source).toEqual(item.source);
          expect((await read()).document.activeDraft).toEqual(before.activeDraft);
        };
        const clipBefore = await savedItems();
        await place(savedClip);
        await page.getByRole("button", { name: "Undo Place saved Research item" }).click();
        await expect.poll(savedItems).toEqual(clipBefore);
        await place(savedClip);
        // Restore the genuine kept-audio worker and place each frozen role.
        researchMedia = { ...researchMedia, python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python") };
        await restartHostAndDatabase();
        await page.reload();
        await editor.waitFor();
        await openStash();
        for (const item of retained.slice(0, -1)) {
          const prior = await savedItems();
          const undoBefore = await history();
          await place(item, item.id === retained[0]?.id);
          const expectedHistory = undoBefore[0] === "Nothing to undo in this session" ? [] : undoBefore;
          await expect.poll(history).toEqual(["Place saved Research item", ...expectedHistory].slice(0, 10));
          await page.getByRole("button", { name: "Undo Place saved Research item" }).click();
          await expect.poll(savedItems).toEqual(prior);
          await place(item);
        }
        const placed = (await read()).document;
        expect(placed.stashResearchItems ?? []).toEqual([]);
        expect(placed.rowAudioSpans?.map(span => span.role ?? "music").sort()).toEqual(["ambience", "dialogue", "dialogue", "effects", "music", "music"]);
        await page.reload();
        await editor.waitFor();
        expect((await read()).document).toEqual(placed);
      } finally {
        audioEnabled = false; audioStale = false; audioPlacementWav = undefined; researchMedia = undefined;
        await restartHostAndDatabase();
        await page.close();
      }
    }, 240_000);

  it("places kept stills from mixed Library search, quick picker and row drag without changing narration", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "Mixed Library stills");
    const text = "alpha beta gamma delta";
    const seeded = editableDocumentFixture(projectId, text);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    const library = page.getByRole("button", { name: "Library", exact: true });
    const action = page.getByRole("button", { name: `Place still ${loggedStill.title} in script` });
    await library.click();
    await expect.poll(() => page.locator(".footage-item--still img").evaluateAll((images) =>
      images.some((img) => (img as HTMLImageElement).naturalWidth > 0 && (img as HTMLImageElement).src.startsWith("blob:")))).toBe(true);
    expect(await page.locator(".footage-item--clip").count()).toBeGreaterThan(0);
    expect(await page.locator(".footage-item--quote").count()).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Stills", exact: true }).click();
    expect(await page.locator(".footage-item--clip").count()).toBe(0);
    await page.getByRole("searchbox", { name: "Search Library" }).fill(loggedStill.credit);
    await action.click();
    await page.getByRole("button", { name: "Place still", exact: true }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length).toBe(1);
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(text);
    await page.getByRole("button", { name: "Undo Add still" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length ?? 0).toBe(0);
    await action.dragTo(row.locator(".visuals-cell"));
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length).toBe(1);
    await page.getByRole("button", { name: "Undo Add still" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length ?? 0).toBe(0);
    await page.getByRole("button", { name: "Close Library" }).click();
    // A filtered/empty first page is not the end of the kept catalog.
    await page.route("**/stills?offset=0", (route) => route.fulfill({
      status: 200, json: { stills: [], nextOffset: 20 },
    }));
    await library.click();
    await expect.poll(() => page.getByRole("button", { name: /more stills/i }).isVisible()).toBe(true);
    await page.getByRole("button", { name: /more stills/i }).click();
    await action.waitFor({ state: "visible" });
    await page.unroute("**/stills?offset=0");
    await page.getByRole("button", { name: "Close Library" }).click();
    await selectText(editor, 0, 5);
    await page.keyboard.press("Control+Shift+F");
    await page.getByRole("button", { name: "Stills", exact: true }).click();
    await action.click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.slots
      .some((slot) => slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId)).toBe(true);
    const saved = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(saved?.text).toBe(text);
    await page.reload();
    await expect.poll(() => page.getByLabel(`Still image: ${loggedStill.title}`).isVisible()).toBe(true);
    expect(await narrationRowFromApi(page, projectId, seeded.rowId)).toEqual(saved);
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])("Stash Research items: captures a quote by drag, attaches and places, then undoes and reloads at $width x $height", async (viewport) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    const projectId = await createProject(page, origin, "Research Stash quote proof");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    try {
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await page.locator("#stash-note").fill("Quote note");
      await page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true }).click();
      await expect.poll(async () => (await load()).document.stashOutline?.length).toBe(1);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      const quote = page.locator(`[data-quote-place-id="${typedQuoteWithoutPicture.itemId}"]`);
      const section = page.locator('[data-stash-section=""] .stash-section-heading');
      await quote.dragTo(section);
      const card = page.locator("[data-stash-research-id]");
      await expect.poll(() => card.locator("blockquote").textContent()).toBe(typedQuoteWithoutPicture.displayText);
      await expect.poll(async () => (await load()).document.stashResearchItems?.length).toBe(1);
      expect((await load()).document.activeDraft.blocks).toEqual(seeded.document.activeDraft.blocks);
      const noteId = (await load()).document.stashOutline![0]!.rowId;
      await card.locator("strong").dragTo(page.locator("[data-stash-research-note]"));
      await expect.poll(async () => (await load()).document.stashResearchItems?.[0]?.noteRowId).toBe(noteId);
      await page.locator("[data-footage-close]").click();
      await card.locator("strong").dragTo(page.locator("[data-row-gap]").first());
      await expect.poll(async () => (await load()).document.stashResearchItems?.length ?? 0).toBe(0);
      await expect.poll(async () => (await load()).document.activeDraft.blocks.some((row) =>
        row.type === "narration" && row.overlayEvents.some((event) => event.quoteBox?.researchQuoteId === typedQuoteWithoutPicture.itemId))).toBe(true);
      await page.getByRole("button", { name: "Undo Place saved Research item" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length).toBe(1);
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await expect.poll(() => page.locator("[data-stash-research-note] blockquote").textContent()).toBe(typedQuoteWithoutPicture.displayText);
      // Button acquisition appends, just like a drag onto the note's end.
      await page.locator("[data-stash-research-note]").getByRole("button", { name: "Add quote from Library" }).click();
      const addQuote = page.locator(".footage-item--quote").filter({ has: quote }).getByRole("button", { name: "Add quote to Stash" });
      await addQuote.waitFor();
      const firstId = (await load()).document.stashResearchItems![0]!.id;
      await addQuote.click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length).toBe(2);
      expect((await load()).document.stashResearchItems![0]!.id).toBe(firstId);
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      // End moves to the end of the visual line, not the row, when both panels narrow Draft.
      await placeCaret(editor, "alpha beta gamma delta".length);
      await editor.press("!");
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe("alpha beta gamma delta!");
      const stale = await load();
      await addQuote.click();
      await expect.poll(() => page.locator("#save-status").textContent()).toMatch(/close the picker and choose again/i);
      expect(await load()).toEqual(stale);
    } finally { await page.close(); }
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])("Stash Research items: captures kept still, attaches to note and places on selected words at $width x $height", async (viewport) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    const projectId = await createProject(page, origin, "Research Stash still proof");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    try {
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await page.locator("#stash-note").fill("Still note");
      await page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true }).click();
      await expect.poll(async () => (await load()).document.stashOutline?.length).toBe(1);
      // The merged unified Library also exposes the same kept still, independently of the dedicated picker.
      await page.getByRole("button", { name: "Library", exact: true }).click();
      const libraryStill = page.getByRole("button", { name: `Place still ${loggedStill.title} in script` });
      await libraryStill.dragTo(page.locator("[data-stash-research-note]"));
      const noteId = (await load()).document.stashOutline![0]!.rowId;
      await expect.poll(async () => (await load()).document.stashResearchItems?.[0])
        .toMatchObject({ kind: "still", noteRowId: noteId, still: loggedStill });
      await page.getByRole("button", { name: "Undo Add Research item to Stash" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length ?? 0).toBe(0);
      await page.locator(".footage-item--still").filter({ hasText: loggedStill.title })
        .getByRole("button", { name: "Add still to Stash" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.[0])
        .toMatchObject({ kind: "still", noteRowId: null, still: loggedStill });
      await page.getByRole("button", { name: "Undo Add Research item to Stash" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length ?? 0).toBe(0);
      await page.getByRole("button", { name: "Close Library" }).click();
      await page.locator("[data-stash-research-note]").getByRole("button", { name: "Add kept still" }).click();
      const stillChoice = page.getByRole("button", { name: `Choose saved Research still: ${loggedStill.title}` });
      await stillChoice.dragTo(page.locator("[data-stash-research-note]"));
      const card = page.locator("[data-stash-research-id]");
      await expect.poll(async () => (await load()).document.stashResearchItems?.[0]).toMatchObject({ kind: "still", still: loggedStill });
      await page.locator("[data-research-still-close]").click();
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      await selectText(editor, 0, 5);
      await card.locator("strong").dragTo(editor, { targetPosition: await textCharacterPosition(editor, 2) });
      await expect.poll(async () => (await load()).document.stashResearchItems?.length ?? 0).toBe(0);
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.slots.some((slot) =>
        slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId)).toBe(true);
      await page.getByRole("button", { name: "Undo Place saved Research item" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length).toBe(1);
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await expect.poll(() => card.locator(".stash-research-text").textContent()).toBe(loggedStill.title);
      await selectText(editor, 0, 5);
      await card.getByRole("button", { name: "Place at selected words or caret" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length ?? 0).toBe(0);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Place saved Research item"]);
      // Like a Library still, a saved still may wait for words on a narration row.
      await page.getByRole("button", { name: "Undo Place saved Research item" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length).toBe(1);
      await card.locator("strong").dragTo(page.locator(`[data-row-id="${seeded.rowId}"] .visuals-cell`));
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals
        ?.some((slot) => slot.payload.kind === "visual" && slot.payload.researchStill?.itemId === loggedStill.itemId)).toBe(true);
      expect((await load()).document.stashResearchItems?.length ?? 0).toBe(0);
      await page.getByRole("button", { name: "Undo Place saved Research item" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.length).toBe(1);
    } finally { await page.close(); }
  }, 90_000);

  it("Stash Research items: captures an edited quote box and refuses a cancelled or unavailable picker", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "Research Stash edited box");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    try {
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      const quote = page.locator(`[data-quote-place-id="${typedQuoteWithoutPicture.itemId}"]`);
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      await quote.dragTo(editor, { targetPosition: await textCharacterPosition(editor, 2) });
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.overlayEvents.length).toBeGreaterThan(0);
      const box = page.locator(".visual-card").filter({ has: page.getByText("Edit quote box", { exact: true }) });
      await box.getByText("Edit quote box", { exact: true }).click();
      const changedCitation = "Edited citation for saved quote";
      await box.getByLabel("Citation", { exact: true }).fill(changedCitation);
      await box.getByRole("button", { name: "Save citation" }).click();
      await expect.poll(() => box.locator(".visual-card__quote-citation").textContent()).toBe(changedCitation);
      await page.locator("[data-footage-close]").click();
      await box.getByRole("button", { name: "Stash quote box" }).click();
      await expect.poll(async () => (await load()).document.stashResearchItems?.[0]).toMatchObject({
        kind: "quote", quote: { citationText: changedCitation },
      });
      const before = await load();
      const history = await page.locator("#undo-history li").allTextContents();
      await page.getByRole("button", { name: "Add kept still", exact: true }).click();
      const stillChoice = page.getByRole("button", { name: `Choose saved Research still: ${loggedStill.title}` });
      await stillChoice.waitFor();
      await page.locator("[data-research-still-close]").click();
      expect(await load()).toEqual(before);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(history);
      let releaseCatalog: () => void = () => undefined;
      const catalogGate = new Promise<void>((resolve) => { releaseCatalog = resolve; });
      const catalogPath = `**/authoring/research/${projectId}/projects`;
      await page.route(catalogPath, async (route) => {
        await catalogGate;
        await route.continue();
      });
      await page.getByRole("button", { name: "Add kept still", exact: true }).click();
      try {
        await expect.poll(() => page.locator("#research-still-panel").getAttribute("aria-busy")).toBe("true");
        expect(await stillChoice.count()).toBe(0);
      } finally { releaseCatalog(); }
      await stillChoice.waitFor();
      await page.unroute(catalogPath);
      researchVisible = false;
      await stillChoice.click();
      await expect.poll(() => page.locator("#save-status").textContent()).toMatch(/research|unavailable|access|refus/i);
      expect(await load()).toEqual(before);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(history);
    } finally { researchVisible = true; await page.close(); }
  }, 90_000);

  it("#691 keeps a multiword drag target visible after Library focus and clears it on cancel", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      const projectId = await createProject(page, origin, "Selected words drag");
      const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
      await saveDocumentFixture(page, projectId, seeded.document);
      await exposeVisualTestApi(page);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      const clip = page.getByRole("button", { name: "Choose footage: Frozen research source" });
      await clip.waitFor({ state: "visible" });
      const before = await appRequest(page, `/authoring/projects/${projectId}/document`);
      expect(before.status).toBe(200);
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      await selectText(editor, 6, 16);
      await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("beta gamma");
      const position = await textCharacterPosition(editor, 13);
      const result = await clip.evaluate((source, { rowId, position }) => {
        const target = document.querySelector(`[data-row-id="${rowId}"] [data-narration-editor]`)!;
        const box = target.getBoundingClientRect();
        const transfer = new DataTransfer();
        const drag = (node: Element, type: string, x = 0, y = 0) => node.dispatchEvent(new DragEvent(type, {
          bubbles: true, cancelable: true, dataTransfer: transfer, clientX: x, clientY: y,
        }));
        const read = () => {
          const overlay = document.querySelector("[data-selected-drop-state]");
          const fragment = overlay?.querySelector(".narration-selected-drop-fragment");
          return { state: overlay?.getAttribute("data-selected-drop-state") ?? null,
            border: fragment ? getComputedStyle(fragment).borderTopStyle : null,
            text: overlay?.textContent ?? "" };
        };
        source.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        (source as HTMLElement).focus();
        document.getSelection()?.removeAllRanges();
        drag(source, "dragstart");
        const dashed = read();
        drag(target, "dragover", box.left + position.x, box.top + position.y);
        const solid = read();
        window.__veraVisualTest!.renderEditor();
        const remounted = document.querySelector(`[data-row-id="${rowId}"] [data-narration-editor]`)!;
        const remountedBox = remounted.getBoundingClientRect();
        drag(remounted, "dragover", remountedBox.left + position.x, remountedBox.top + position.y);
        const redrawn = read();
        drag(source, "dragover");
        const outside = read();
        // The browser delivers dragend to the source even after it is removed;
        // it must not depend on bubbling through the document.
        source.remove();
        drag(source, "dragend");
        return { dashed, solid, redrawn, outside, after: read(), narration: remounted.textContent };
      }, { rowId: seeded.rowId, position });
      expect(result.dashed).toMatchObject({ state: "available", border: "dashed" });
      expect(result.solid).toMatchObject({ state: "active", border: "solid",
        text: "Attach to “beta gamma” · exactly these words" });
      expect(result.redrawn).toEqual(result.solid);
      expect(result.outside).toMatchObject({ state: "available", border: "dashed" });
      expect(result.after.state).toBeNull();
      expect(result.narration).toBe(seeded.firstRowText);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
      expect(await appRequest(page, `/authoring/projects/${projectId}/document`)).toEqual(before);
    } finally {
      await page.close();
    }
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#691 places exact multiword Library footage and quote with one Undo at $width x $height",
    async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, `Exact Library drop ${viewport.width}`);
        const seeded = editableDocumentFixture(projectId, "alpha beta beacon before dawn");
        const initial = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
        if (initial?.type !== "narration") throw new Error("missing fixture row");
        await saveDocumentFixture(page, projectId, seeded.document);
        await page.goto(`${origin}/classic?project=${projectId}`);
        await page.getByRole("button", { name: "Library", exact: true }).click();
        const clip = page.getByRole("button", { name: "Choose footage: Frozen research source" });
        const quote = page.locator(`[data-quote-place-id="${typedQuoteWithPicture.itemId}"]`);
        await clip.waitFor();
        await quote.waitFor();
        const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
        const editor = row.locator("[data-narration-editor]");
        const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const before = await load();
        // Observe the real browser drag events, including the transient range
        // styling before the drop handler clears the overlay.
        await page.evaluate(() => {
          const observations: string[] = [];
          document.documentElement.dataset.libraryDragObservations = "[]";
          for (const name of ["dragstart", "dragover"]) document.addEventListener(name, () => {
            const overlay = document.querySelector("[data-selected-drop-state]");
            const fragment = overlay?.querySelector(".narration-selected-drop-fragment");
            if (!overlay || !fragment) return;
            const observation = [overlay.getAttribute("data-selected-drop-state"),
              getComputedStyle(fragment).borderTopStyle, overlay.textContent].join("|");
            if (!observations.includes(observation)) observations.push(observation);
            document.documentElement.dataset.libraryDragObservations = JSON.stringify(observations);
          }, name === "dragover");
        });
        const select = async () => {
          await selectText(editor, 6, 24);
          await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("beta beacon before");
          return textCharacterPosition(editor, 13);
        };
        for (const [source, label] of [[clip, "Add footage"], [quote, "Add quote"]] as const) {
          const position = await select();
          if (label === "Add quote") {
            // A Library control may retain the native selection while taking
            // focus. A subsequent quote drag must still attach the entire span.
            await page.locator('[data-footage-kind="quotes"]').click();
            await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("beta beacon before");
          }
          const path = label === "Add footage" ? "research-insert" : "research-quote-insert";
          const response = page.waitForResponse((r) => r.url().endsWith("/authoring/" + path) && r.request().method() === "POST");
          await source.dragTo(editor, { targetPosition: position });
          const result = await response;
          expect(result.ok(), await result.text()).toBe(true);
          expect(result.request().postDataJSON()).toMatchObject({ placement: {
            kind: "selected_words", rowId: initial.id,
            startTokenId: initial.tokens[1]!.id, endTokenId: initial.tokens[3]!.id,
          } });
          await expect.poll(() => page.locator("#undo-history li").allTextContents()).toEqual([label]);
          await expect.poll(async () => {
            const saved = await load();
            return saved.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
          }).not.toEqual(initial);
          const saved = await load();
          const placed = saved.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
          if (placed?.type !== "narration") throw new Error("missing placed narration");
          expect(placed.text).toBe(initial.text);
          expect(placed.tokens).toEqual(initial.tokens);
          expect(placed.unattachedVisuals ?? []).toHaveLength(0);
          const slot = placed.primaryVisualSequence?.slots.find((item) => item.kind === "content" &&
            item.payload.kind === "visual" && (label === "Add footage"
              ? item.payload.researchClip?.clipId === loggedClip.id
              : item.payload.researchQuotePicture?.ownerKind === "quote"));
          if (slot?.kind !== "content") throw new Error("missing attached visual");
          expect(slot.boundaryBefore).toMatchObject({ kind: "spoken_word", anchor: { tokenId: initial.tokens[1]!.id } });
          expect(projectPrimarySequenceV2(saved.document).rows.find((item) => item.blockId === placed.id)
            ?.brackets.find((item) => item.slotId === slot.id)).toMatchObject({ startTokenIndex: 1, endTokenIndexExclusive: 4 });
          if (label === "Add quote") {
            expect(placed.overlayEvents).toHaveLength(initial.overlayEvents.length + 1);
            expect(placed.overlayEvents.find((event) => event.quoteBox?.researchQuoteId === typedQuoteWithPicture.itemId))
              .toMatchObject({ timing: { kind: "timed",
                start: { kind: "word", anchor: { tokenId: initial.tokens[1]!.id } },
                end: { kind: "audible_word_end", anchor: { tokenId: initial.tokens[3]!.id } },
              } });
          }
          await expect.poll(() => page.locator("[data-selected-drop-state]").count()).toBe(0);
          await page.getByRole("button", { name: "Undo " + label, exact: true }).click();
          await expect.poll(async () => (await load()).document.activeDraft.blocks).toEqual(before.document.activeDraft.blocks);
          expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
          if (label === "Add quote") await page.locator('[data-footage-kind="all"]').click();
        }
        const observations: unknown = JSON.parse(await page.locator("html").getAttribute("data-library-drag-observations") ?? "[]");
        expect(observations).toContain("available|dashed|");
        expect(observations).toContain("active|solid|Attach to “beta beacon before” · exactly these words");

        // A highlighted range must not change the existing right-column route.
        await select();
        await clip.dragTo(row.locator(".visuals-cell"));
        await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length).toBe(1);
        await page.getByRole("button", { name: "Undo Add footage" }).click();
        await expect.poll(async () => (await load()).document.activeDraft.blocks).toEqual(before.document.activeDraft.blocks);

        // A detached/changed editor must not silently fall back to a waiting
        // clip or a single-word quote. Simulate a DOM change between dragstart
        // and drop without modifying the saved document.
        const stable = await load();
        for (const source of [clip, quote]) {
          const position = await select();
          await source.evaluate((node, { rowId, position }) => {
            const editor = document.querySelector(`[data-row-id="${rowId}"] [data-narration-editor]`)!;
            const box = editor.getBoundingClientRect();
            const transfer = new DataTransfer();
            const drag = (target: Element, type: string) => target.dispatchEvent(new DragEvent(type, {
              bubbles: true, cancelable: true, dataTransfer: transfer,
              clientX: box.left + position.x, clientY: box.top + position.y,
            }));
            node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
            drag(node, "dragstart");
            const extra = document.createTextNode("changed");
            editor.append(extra);
            drag(editor, "dragover");
            drag(editor, "drop");
            extra.remove();
            drag(node, "dragend");
          }, { rowId: seeded.rowId, position });
          await expect.poll(() => page.locator("#save-status").textContent()).toContain("changed");
          expect(await load()).toEqual(stable);
          expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
        }

        // The catalog remains visible but the host must freshly authorize the
        // selected drop. Denial must not publish a document or create Undo.
        const position = await select();
        researchVisible = false;
        try {
          const denied = page.waitForResponse((r) => r.url().endsWith("/authoring/research-insert") && r.request().method() === "POST");
          await clip.dragTo(editor, { targetPosition: position });
          expect((await denied).status()).toBe(403);
          await expect.poll(() => page.locator("#save-status").textContent()).toBe("research_project_forbidden");
          expect(await load()).toEqual(stable);
          expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
        } finally { researchVisible = true; }
      } finally {
        await page.close();
      }
    }, 90_000);

  it("#686 replaces exact anchored and wordless Footage through authorized saves and one Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    // A slow usage read re-rendered the Library mid-drag and cancelled the drop on CI.
    await page.route("**/research-footage-overlap", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    const originalCatalog = researchClips;
    const original = { ...loggedClip, selection: { ...loggedClip.selection,
      exportStartMs: 500, exportEndMs: 834, transcriptStartMs: 542, transcriptEndMs: 792 } };
    const incoming = { ...original, id: randomUUID(), englishText: "Incoming transcript",
      video: { ...loggedClip.video, title: "Incoming footage" } };
    const unavailable = { ...original, id: randomUUID(),
      video: { ...loggedClip.video, title: "Unavailable footage" } };
    researchClips = [original, incoming, unavailable];
    try {
      const projectId = await createProject(page, origin, "Replace verified Footage");
      const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
      const hold = researchOccurrence(886100, false);
      const longHold = researchOccurrence(886200, false);
      hold.researchClip = snapshotResearchCandidateV2(original);
      longHold.researchClip = hold.researchClip;
      hold.visualOnlyTiming.durationOverrideMs = 250;
      longHold.visualOnlyTiming.durationOverrideMs = 500;
      seeded.document.activeDraft.blocks.push(hold, longHold);
      await saveDocumentFixture(page, projectId, seeded.document);
      await exposeVisualTestApi(page);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const rowLocator = page.locator(`[data-row-id="${seeded.rowId}"]`);
      await rowLocator.waitFor();
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => (await appRequest(page, path)).body as SavedDocument;
      const row = (await read()).document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
      if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("Missing narration fixture");
      const pick = { researchProjectId: loggedClip.projectId, clipId: loggedClip.id, clipVersion: loggedClip.version,
        placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
          expectedSequenceVersion: row.primaryVisualSequence.version,
          startTokenId: row.tokens[1]!.id, endTokenId: row.tokens[1]!.id } };
      expect(await page.evaluate((selection) => window.__veraVisualTest!.queueResearchClipInsert(selection), pick)).toBe(true);
      await expect.poll(() => rowLocator.locator("[data-footage-placement]").count()).toBe(1);
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
      const frozen = await read();
      const frozenRow = frozen.document.activeDraft.blocks.find((item) => item.id === row.id);
      if (frozenRow?.type !== "narration") throw new Error("Missing saved narration");
      const slot = frozenRow.primaryVisualSequence?.slots.find((item) =>
        item.kind === "content" && item.payload.kind === "visual" && item.payload.researchClip);
      if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing Footage target");
      const mediaRoot = await realpath(await mkdtemp(join(directory, "replacement-")));
      const exportRoot = join(mediaRoot, "exports");
      const preparedInputs = join(mediaRoot, "prepared");
      await mkdir(exportRoot);
      await mkdir(preparedInputs);
      const proofs = new Map<string, Awaited<ReturnType<typeof makeResearchBindingProofMedia>>>();
      for (const clip of [original, incoming]) {
        const proofRoot = await mkdtemp(join(mediaRoot, "cut-"));
        const media = await makeResearchBindingProofMedia(
          proofRoot, snapshotResearchCandidateV2(clip), row.id, slot.payload.payloadId,
        );
        proofs.set(clip.id, media);
        await cp(dirname(media.path), join(exportRoot, clip.id), { recursive: true });
      }
      const audio = join(preparedInputs, "narration.wav");
      await execFile("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
        "-t", "1", "-c:a", "pcm_s16le", audio]);
      const digest = (value: string | Buffer) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
      const audioBytes = await readFile(audio);
      const audioHash = digest(audioBytes);
      const { dependencies } = JSON.parse(readFileSync(DOCUMENT_FIXTURE, "utf8")) as { dependencies: CompilerDependenciesV2 };
      const map = dependencies.narrationTimingMaps[0]!;
      const sampleClock = { numerator: 20, denominator: 1 };
      const [firstTiming, ...wordTimings] = frozenRow.tokens.map((token, index) => ({
        tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
        startTime: index ? { ...sourceDurationV2(index * 2, sampleClock) } : { numerator: 0, denominator: 1 },
        audibleEnd: { ...sourceDurationV2(index * 2 + 1, sampleClock) }, endBasis: "evidenced_audible_end" as const,
      }));
      if (!firstTiming) throw new Error("Missing first word timing");
      dependencies.document = { ...dependencies.document, projectId, documentId: frozen.document.id };
      dependencies.narrationTimingMaps = [{
        ...map, blockId: frozenRow.id, blockRevision: frozenRow.version, textHash: digest(frozenRow.text), audioHash,
        audio: { ...map.audio!, audioHash, durationSamples: 48000 },
        tokens: [firstTiming, ...wordTimings],
      }];
      await writeFile(join(preparedInputs, "script.json"), JSON.stringify(frozen.document));
      await writeFile(join(preparedInputs, "compiler-dependencies.json"), JSON.stringify(dependencies));
      await writeFile(join(preparedInputs, "media-paths.json"), JSON.stringify({ [`source:${map.narrationAssetId}`]: audio }));
      researchMedia = { projectId, mediaRoot, exportRoot, preparedInputs, cwd: REPOSITORY_ROOT,
        python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python") };
      await restartHostAndDatabase();
      const bound = await appRequest(page, "/authoring/research-media", "POST", {
        timelineProjectId: projectId, payloadId: slot.payload.payloadId, action: "bind",
        expectedRevision: frozen.revision, expectedDigest: frozen.digest,
        expectedRowEditRevision: frozen.document.rowEditRevision ?? 0,
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(200);
      await page.reload();
      await rowLocator.waitFor();
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      const trim = { kind: "trim_research_clip", payloadId: slot.payload.payloadId,
        edge: "range", startFrame: 1, endFrame: 6 };
      expect(await page.evaluate((command) => {
        const api = window.__veraVisualTest!;
        return api.queueResearchTrim(api.researchTrimBasis(), command);
      }, trim)).toBe(true);
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
      const before = await read();
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByLabel("Show used").check();
      const clip = page.getByRole("button", { name: "Choose footage: Incoming footage" });
      const card = (id: string) => page.locator(`[data-footage-placement="${id}"]`);
      await page.evaluate(() => {
        new MutationObserver(() => {
          const highlighted = document.querySelector(".visual-card--replace-footage");
          if (highlighted?.querySelector("[role=status]")?.textContent === "Replace footage") {
            document.documentElement.dataset.replacementCue = getComputedStyle(highlighted).outlineStyle;
          }
        }).observe(document.getElementById("script-rows")!, { childList: true, subtree: true });
      });
      const replacePath = "/authoring/research-replace";
      const drop = async (source: Locator, target: Locator, expectedStatus: number) => {
        const [response] = await Promise.all([
          page.waitForResponse((candidate) => candidate.url().endsWith(replacePath)),
          source.dragTo(target),
        ]);
        expect(response.status(), await response.text()).toBe(expectedStatus);
        return response.request().postDataJSON() as unknown;
      };
      await appendFile(audio, "changed");
      await drop(clip, card(slot.id), 422);
      expect(await read()).toEqual(before);
      await writeFile(audio, audioBytes);
      const replacementRequest = await drop(clip, card(slot.id), 200) as { clientMutationId: string };
      await expect.poll(async () => (await read()).revision).toBe(before.revision + 1);
      const replaced = await read();
      expect(await page.locator("html").getAttribute("data-replacement-cue")).toBe("solid");
      const priorRow = before.document.activeDraft.blocks.find((item) => item.id === row.id);
      const nextRow = replaced.document.activeDraft.blocks.find((item) => item.id === row.id);
      if (priorRow?.type !== "narration" || nextRow?.type !== "narration") throw new Error("Narration missing after replacement");
      expect(nextRow.text).toBe(priorRow.text);
      expect(nextRow.tokens).toEqual(priorRow.tokens);
      expect(nextRow.primaryVisualSequence?.slots.filter((item) => item.id !== slot.id))
        .toEqual(priorRow.primaryVisualSequence?.slots.filter((item) => item.id !== slot.id));
      expect(nextRow.primaryVisualSequence?.slots.find((item) => item.id === slot.id)).toMatchObject({
        boundaryBefore: slot.boundaryBefore, relation: slot.relation,
        payload: { researchClip: { clipId: incoming.id }, selectedSourceRange: { startFrame: 0, durationFrames: 2 } },
      });
      expect(replaced.document.activeDraft.blocks.filter((item) => item.id !== row.id))
        .toEqual(before.document.activeDraft.blocks.filter((item) => item.id !== row.id));
      expect((await appRequest(page, path, "PUT", { expectedRevision: replaced.revision,
        clientMutationId: randomUUID(), document: before.document })).status).toBe(409);
      const replay = await appRequest(page, replacePath, "POST", replacementRequest);
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ duplicateDelivery: true, digest: replaced.digest, undoProof: expect.any(String) as string });
      expect((replay.body as { undoProof: string }).undoProof).toMatch(/^[a-f0-9]{64}$/u);
      expect((await appRequest(page, replacePath, "POST", { ...replacementRequest, clientMutationId: randomUUID() })).status).toBe(409);
      await drop(clip, card(longHold.id), 422);
      const missing = page.getByRole("button", { name: "Choose footage: Unavailable footage" });
      await drop(missing, card(hold.id), 422);
      await expect.poll(() => page.locator("#save-status").textContent()).toContain("unavailable");
      expect(await read()).toEqual(replaced);
      const badRoot = await mkdtemp(join(mediaRoot, "tampered-cut-"));
      const badMedia = await makeResearchBindingProofMedia(
        badRoot, snapshotResearchCandidateV2(unavailable), hold.id, hold.payload.payloadId,
      );
      await appendFile(badMedia.path, "changed");
      await cp(dirname(badMedia.path), join(exportRoot, unavailable.id), { recursive: true });
      await drop(missing, card(hold.id), 422);
      expect(await read()).toEqual(replaced);
      await page.getByRole("button", { name: "Undo Replace footage" }).click();
      await expect.poll(async () => (await read()).document.activeDraft).toEqual(before.document.activeDraft);

      await drop(clip, card(slot.id), 200);
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
      await drop(clip, card(hold.id), 200);
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
      const final = await read();
      const finalHold = final.document.activeDraft.blocks.find((item) => item.id === hold.id);
      if (finalHold?.type !== "visual_only") throw new Error("Missing saved wordless hold");
      expect(finalHold).toMatchObject({
        researchClip: { clipId: incoming.id },
        visualOnlyTiming: { placementDuration: { numerator: 1, denominator: 4 },
          selectedSourceRange: { startFrame: 0, durationFrames: 6 } },
      });
      const descriptor = await proofs.get(incoming.id)!.rebind(finalHold);
      const needs = resolveMediaRequirementsV2({
        ...final.document, activeDraft: { blocks: [finalHold], supportingItems: [] },
      }, {
        timing: [], defaults: dependencies.authoringDefaults,
        frameRate: dependencies.timeline.frameRate, sourceDescriptors: [descriptor],
      });
      expect(needs).toMatchObject({ ok: true, durationFrames: 6, requirements: [{
        recordRange: { startFrame: 0, endFrame: 6 },
        requestedRange: { duration: { numerator: 1, denominator: 4 } },
        sourceSufficiency: "sufficient",
      }] });
      await page.reload();
      await expect.poll(() => card(slot.id).textContent()).toContain("Incoming transcript");
      await expect.poll(() => card(hold.id).textContent()).toContain("Incoming transcript");
      expect(await read()).toEqual(final);
    } finally {
      researchMedia = undefined;
      researchClips = originalCatalog;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 90_000);

  it("drags authorized Research footage to narration and an exact row gap with one Undo per placement", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "Research drag to script");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.route("**/authoring/research/**/clips", (route) => route.fulfill({
      status: 200,
      json: { clips: [{ ...loggedClip, projectId: loggedClip.projectId.toUpperCase() }] },
    }));
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    const clip = page.getByRole("button", { name: "Choose footage: Frozen research source" });
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    await clip.dragTo(row.locator(".visuals-cell"));
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length).toBe(1);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add footage"]);
    await page.getByRole("button", { name: "Undo Add footage" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals?.length ?? 0).toBe(0);
    await clip.dragTo(page.locator("[data-row-gap]").first());
    await expect.poll(async () => {
      const result = await appRequest(page, `/authoring/projects/${projectId}/document`);
      return (result.body as SavedDocument).document.activeDraft.blocks.filter((item) =>
        item.type === "visual_only" && item.researchClip?.clipId === loggedClip.id).length;
    }).toBe(1);
    await page.reload();
    await expect.poll(() => page.locator('[data-row-kind="visual_only"] .visual-card').count()).toBeGreaterThan(0);
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#643 places quoted words inline, attaches to selected words, and inserts a Need to Find row at $width x $height",
    async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const projectId = await createProject(page, origin, `Quote placement ${viewport.width}`);
      const seeded = editableDocumentFixture(projectId, "alpha beta beacon before dawn");
      const initialBlocks = structuredClone(seeded.document.activeDraft.blocks);
      await saveDocumentFixture(page, projectId, seeded.document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      const webQuoteButton = page.locator(`[data-quote-place-id="${loggedQuote.itemId}"]`);
      const typedPictureButton = page.locator(`[data-quote-place-id="${typedQuoteWithPicture.itemId}"]`);
      const typedMissingButton = page.locator(`[data-quote-place-id="${typedQuoteWithoutPicture.itemId}"]`);
      await expect.poll(() => webQuoteButton.isVisible()).toBe(true);
      await expect.poll(() => typedPictureButton.isVisible()).toBe(true);
      await expect.poll(() => typedMissingButton.isVisible()).toBe(true);

      const webQuoteCard = page.locator(".footage-item--quote").filter({ has: webQuoteButton });
      const previewButton = webQuoteCard.locator("[data-quote-picture-preview]");
      await previewButton.click();
      await expect.poll(() => webQuoteCard.locator("img[data-quote-preview-image]").getAttribute("src"))
        .toMatch(/^blob:/u);

      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      const gapPosition = await textCharacterPosition(editor, seeded.firstRowText.indexOf("beacon") + "beacon".length);
      await webQuoteButton.dragTo(editor, { targetPosition: gapPosition });
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text ?? "")
        .toContain(`“${loggedQuote.text}”`);
      let row = await narrationRowFromApi(page, projectId, seeded.rowId);
      if (!row) throw new Error("missing narration after quote insertion");
      const insertedAt = row.text.indexOf(`“${loggedQuote.text}”`);
      expect(insertedAt).toBeGreaterThan(row.text.indexOf("beacon"));
      expect(insertedAt).toBeLessThan(row.text.indexOf("before"));
      expect(row.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchQuotePicture?.ownerKind === "web_capture")).toBe(true);
      expect(row.overlayEvents.filter((event) => event.quoteBox?.researchQuoteId === loggedQuote.itemId)).toHaveLength(1);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add quote"]);
      const background = page.locator(`[data-row-id="${seeded.rowId}"] .visual-card[data-kind="image"]`);
      await expect.poll(() => background.locator(".visual-card__image img").getAttribute("src", { timeout: 500 }))
        .toMatch(/^blob:/u);
      const quoteBox = page.locator(`[data-row-id="${seeded.rowId}"] .visual-card[data-overlay-id="${row.overlayEvents[0]!.id}"]`);
      await expect.poll(() => quoteBox.locator(".visual-card__quote-text").textContent()).toBe(loggedQuote.displayText);
      expect(await quoteBox.locator(".visual-card__quote-speaker").textContent()).toContain("Mara Vale");
      expect(await quoteBox.locator(".visual-card__quote-citation em").textContent()).toBe("The Harbor Ledger");
      expect(await quoteBox.locator(".visual-card__quote-range").textContent()).toMatch(/^Range · words/u);
      await quoteBox.getByText("Edit quote box", { exact: true }).click();
      const editedCitation = "🌊 " + loggedQuote.citationText;
      await quoteBox.getByLabel("Citation", { exact: true }).fill(editedCitation);
      await quoteBox.getByRole("button", { name: "Save citation" }).click();
      await expect.poll(() => quoteBox.locator(".visual-card__quote-citation").textContent()).toBe(editedCitation);
      expect(await quoteBox.locator(".visual-card__quote-citation em").textContent()).toBe("The Harbor Ledger");
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(row.text);
      await page.getByRole("button", { name: "Undo Edit quote box" }).click();
      if (viewport.width === 1280) {
        const originalDisplay = loggedQuote.displayText;
        const changedDisplay = "[A clue] surfaced.";
        await quoteBox.getByText("Edit quote box", { exact: true }).click();
        await quoteBox.getByLabel("Display text", { exact: true }).fill(changedDisplay);
        await quoteBox.getByRole("button", { name: "Save display text" }).click();
        await expect.poll(() => loggedQuote.displayText).toBe(changedDisplay);
        await expect.poll(() => quoteBox.locator(".visual-card__quote-text").textContent()).toBe(changedDisplay);
        expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(row.text);
        await page.getByRole("button", { name: "Undo Edit quote box" }).click();
        await expect.poll(() => loggedQuote.displayText).toBe(originalDisplay);
        await expect.poll(() => quoteBox.locator(".visual-card__quote-text").textContent()).toBe(originalDisplay);
      }
      await page.getByRole("button", { name: "Undo Add quote" }).click();
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text)
        .toBe(seeded.firstRowText);
      await expect.poll(async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument)
        .toMatchObject({ document: { activeDraft: { blocks: initialBlocks } } });

      row = await narrationRowFromApi(page, projectId, seeded.rowId);
      if (!row) throw new Error("missing narration before quote attachment");
      const selectedStart = row.text.indexOf("beta");
      await selectText(editor, selectedStart, selectedStart + "beta".length);
      await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? "")).toBe("beta");
      const wordPosition = await textCharacterPosition(editor, selectedStart + 2);
      await typedPictureButton.dragTo(editor, { targetPosition: wordPosition });
      await expect.poll(async () => {
        const placed = await narrationRowFromApi(page, projectId, seeded.rowId);
        return placed?.overlayEvents.some((event) => event.quoteBox?.researchQuoteId === typedQuoteWithPicture.itemId);
      }).toBe(true);
      row = await narrationRowFromApi(page, projectId, seeded.rowId);
      expect(row?.text).toBe(seeded.firstRowText);
      expect(row?.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchQuotePicture?.ownerKind === "quote")).toBe(true);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add quote"]);
      await page.getByRole("button", { name: "Undo Add quote" }).click();
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text)
        .toBe(seeded.firstRowText);

      await typedMissingButton.dragTo(page.locator("#script-rows [data-row-gap]").first());
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(2);
      const rows = await narrationRowsFromApi(page, projectId);
      const newRow = rows.find((item) => item.id !== seeded.rowId);
      expect(newRow?.text).toContain(`“${typedQuoteWithoutPicture.text}”`);
      expect(newRow?.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.pictureKind === "unresolved_visual")).toBe(true);
      expect(newRow?.overlayEvents.some((event) => event.quoteBox?.researchQuoteId === typedQuoteWithoutPicture.itemId)).toBe(true);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add quote"]);
      await page.getByRole("button", { name: "Undo Add quote" }).click();
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(1);
      await webQuoteButton.dragTo(page.locator("#script-rows [data-row-gap]").first());
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(2);
      await page.reload();
      await expect.poll(() => page.locator(".visual-card__quote-text").textContent()).toBe(loggedQuote.displayText);
      await expect.poll(() => page.locator("[data-quote-picture-media] img").count()).toBe(1);

      const savedRows = await narrationRowsFromApi(page, projectId);
      const first = page.locator(`#script-rows [data-row-id="${savedRows[0]!.id}"]`);
      const second = page.locator(`#script-rows [data-row-id="${savedRows[1]!.id}"]`);
      await first.hover();
      await first.locator("[data-row-action-trigger]").click();
      await first.getByRole("menuitem", { name: "Select range" }).click();
      await second.locator(".narration-cell").click();
      await page.getByRole("button", { name: "Stash selected rows" }).click();
      const group = page.locator("#stash-panel [data-stash-group-id]");
      await group.waitFor({ state: "visible" });
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(0);
      await group.locator(".stash-entry-text").dragTo(page.locator("#script-rows [data-row-gap] [data-row-add]").first());
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((item) => ({
        id: item.id, text: item.text, sequence: item.primaryVisualSequence, overlays: item.overlayEvents,
      }))).toEqual(savedRows.map((item) => ({
        id: item.id, text: item.text, sequence: item.primaryVisualSequence, overlays: item.overlayEvents,
      })));
      await page.reload();
      await expect.poll(() => page.locator(".visual-card__quote-text").textContent()).toBe(loggedQuote.displayText);
      await expect.poll(() => page.locator("[data-quote-picture-media] img").count()).toBe(1);
      await page.close();
    },
  120_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])("#750 previews and preserves the exact kept Stash quote picture at $width × $height", async (viewport) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const originalPin = structuredClone(quotePictures.get(loggedQuote.itemId)!);
    observedRetainedPins = [];
    try {
      // Observe the actual rendered Blob without bypassing the application's CSP.
      await page.addInitScript(() => {
        const images = new Map<string, Promise<number[]>>();
        Object.assign(window, { quotePictureBlobs: images });
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (object) => {
          const url = create(object);
          if (object instanceof Blob && object.type.startsWith("image/")) {
            images.set(url, object.arrayBuffer().then((bytes) => [...new Uint8Array(bytes)]));
          }
          return url;
        };
      });
      await page.setViewportSize(viewport);
      const projectId = await createProject(page, origin, "Pending restored quote picture");
      const fixture = editableDocumentFixture(projectId, "Opening words");
      await saveDocumentFixture(page, projectId, fixture.document);
      const path = `/authoring/projects/${projectId}/document`;
      const saved = async () => (await appRequest(page, path)).body as SavedDocument;
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.locator(`[data-quote-place-id="${loggedQuote.itemId}"]`)
        .dragTo(page.locator("#script-rows [data-row-gap]").first());
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(2);
      const quoteRow = (await narrationRowsFromApi(page, projectId)).find((row) => row.id !== fixture.rowId)!;
      const slot = quoteRow.primaryVisualSequence?.slots.find((item) => item.kind === "content" &&
        item.payload.kind === "visual" && item.payload.researchQuotePicture);
      expect(slot).toMatchObject({ kind: "content", payload: { researchQuotePicture: { original: { sha256: browserStillHash } } } });
      if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing kept quote slot");
      const picturePath = `/authoring/research/${projectId}/quote-pictures/${slot.payload.payloadId}`;
      expect(slot.payload.researchQuotePicture).toEqual(originalPin);
      // A distinct saved quote remains in Draft; selection must use the restored payload ID.
      await page.locator(`[data-quote-place-id="${typedQuoteWithPicture.itemId}"]`)
        .dragTo(page.locator("#script-rows [data-row-gap]").last());
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(3);
      const row = page.locator(`#script-rows [data-row-id="${quoteRow.id}"]`);
      const expectRetainedPicture = async () => {
        const image = row.locator("[data-quote-picture-media] img");
        await row.scrollIntoViewIfNeeded();
        await expect.poll(async () => {
          if (await image.count() !== 1) return false;
          return image.evaluate((node) => node instanceof HTMLImageElement && node.complete &&
            node.naturalWidth > 0 && node.src.startsWith("blob:"));
        }).toBe(true);
        const bytes = await image.evaluate((node) => (window as unknown as {
          quotePictureBlobs: Map<string, Promise<number[]>>;
        }).quotePictureBlobs.get((node as HTMLImageElement).src));
        expect(bytes).toBeDefined();
        expect(createHash("sha256").update(Buffer.from(bytes!)).digest("hex")).toBe(browserStillHash);
        expect(await row.locator(".visual-card__quote-text").textContent()).toBe(loggedQuote.displayText);
      };
      await page.reload();
      await expectRetainedPicture();
      await row.hover();
      await row.locator("[data-row-action-trigger]").click();
      await row.getByRole("menuitem", { name: "Stash row" }).click();
      await expect.poll(async () => (await saved()).document.stash?.flatMap((bundle) => bundle.rows)
        .find((item) => item.id === quoteRow.id)).toEqual(quoteRow);
      await page.reload();
      const baseline = await saved();
      expect(baseline.document.activeDraft.blocks.some((item) => item.id === quoteRow.id)).toBe(false);
      let writes = 0;
      page.on("request", (request) => {
        if (request.method() === "PUT" && new URL(request.url()).pathname === path) writes++;
      });
      const order = () => page.locator("#script-rows .script-row").evaluateAll((rows) =>
        rows.map((element) => element.getAttribute("data-row-id")));
      const restore = async () => {
        await page.getByRole("button", { name: "Sort rows", exact: true }).click();
        if (!await page.locator("#stash-panel").isVisible()) {
          await page.getByRole("button", { name: "Stash", exact: true }).click();
        }
        const entry = page.locator(`#stash-panel [data-stash-row-id="${quoteRow.id}"]`);
        await entry.locator(".stash-entry-text").dragTo(page.locator(`#script-rows [data-row-id="${fixture.rowId}"]`),
          { targetPosition: { x: 30, y: 2 } });
        await row.getByRole("button", { name: /^Expand /u }).click();
      };
      const preview = async () => {
        await page.getByRole("button", { name: "← Back to script" }).click();
        expect(await page.locator("#script-rows [contenteditable]").count()).toBe(0);
      };
      const discard = async () => {
        page.once("dialog", async (dialog) => await dialog.accept());
        await page.getByRole("button", { name: "Discard all" }).click();
        await page.getByRole("button", { name: "Sort rows", exact: true }).waitFor();
        expect(await saved()).toEqual(baseline);
        expect(writes).toBe(0);
      };
      observedRetainedPins.length = 0;
      await restore();
      expect(await saved()).toEqual(baseline);
      expect(writes).toBe(0);
      await expectRetainedPicture();
      expect(observedRetainedPins).toContainEqual(originalPin);
      await preview();
      await expectRetainedPicture();
      const restoredOrder = await order();
      expect(restoredOrder).toEqual([quoteRow.id, ...baseline.document.activeDraft.blocks.map((item) => item.id)]);
      expect(await saved()).toEqual(baseline);
      expect(writes).toBe(0);
      await discard();
      await page.reload();
      await page.locator("#script-rows").waitFor();
      expect(await order()).toEqual(baseline.document.activeDraft.blocks.map((item) => item.id));
      expect(await saved()).toEqual(baseline);

      // Current thumbnail remains available, but the original retained revision does not.
      quotePictures.set(loggedQuote.itemId, { ...originalPin, revisionId: randomUUID() });
      const unavailable = page.waitForResponse((response) =>
        new URL(response.url()).pathname === picturePath && response.status() === 404);
      await restore();
      await unavailable;
      await preview();
      const media = row.locator("[data-quote-picture-media]");
      await expect.poll(() => media.locator(".visual-art").count()).toBe(1);
      expect(await media.locator("img").count()).toBe(0);
      expect(await saved()).toEqual(baseline);
      await discard();
      quotePictures.set(loggedQuote.itemId, originalPin);

      await restore();
      await expectRetainedPicture();
      await preview();
      await expectRetainedPicture();
      await page.getByRole("button", { name: "Return to Sorting" }).click();
      await page.getByRole("button", { name: "Accept", exact: true }).click();
      await expect.poll(async () => (await saved()).revision).toBe(baseline.revision + 1);
      await page.getByRole("button", { name: "Sort rows", exact: true }).waitFor();
      const accepted = await saved();
      expect(accepted.document.activeDraft.blocks.map((item) => item.id)).toEqual(restoredOrder);
      expect(accepted.document.stash?.flatMap((bundle) => bundle.rows).some((item) => item.id === quoteRow.id) ?? false).toBe(false);
      const restored = accepted.document.activeDraft.blocks.find((item) => item.id === quoteRow.id);
      expect(restored).toMatchObject({ primaryVisualSequence: quoteRow.primaryVisualSequence, overlayEvents: quoteRow.overlayEvents });
      expect(writes).toBe(1);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Sort rows"]);
      await page.reload();
      await expectRetainedPicture();
      expect(await saved()).toEqual(accepted);
      expect(writes).toBe(1);
    } finally {
      observedRetainedPins = undefined;
      quotePictures.set(loggedQuote.itemId, originalPin);
      await page.close();
    }
  }, 120_000);

  it("opens Footage by keyboard at 1024px, restores focus on Escape and reports no authorized project", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1024, height: 768 });
    const projectId = await createProject(page, origin, "Keyboard accessible Research Footage");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor({ state: "visible" });
    await page.locator("#script-title").focus();
    await page.keyboard.press("Control+Shift+F");
    await expect.poll(() => page.getByRole("searchbox", { name: "Search Library" }).evaluate((node) =>
      document.activeElement === node)).toBe(true);
    expect((await page.locator(".script-paper").boundingBox())?.width).toBeGreaterThan(400);
    await page.getByRole("searchbox", { name: "Search Library" }).press("Escape");
    expect(await page.getByRole("button", { name: "Library", exact: true }).getAttribute("aria-expanded")).toBe("false");
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("script-title");
    researchVisible = false;
    try {
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await expect.poll(() => page.locator("[data-footage-status]").textContent())
        .toContain("No authorized Research projects are available");
      expect(await page.locator(".footage-item").count()).toBe(0);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
      researchVisible = true;
      await page.getByRole("button", { name: "Close Library" }).click();
      await page.route("**/authoring/research/**", (route) => route.fulfill({ status: 503,
        contentType: "application/json", body: JSON.stringify({ error: "research_unavailable" }) }));
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await expect.poll(() => page.locator("[data-footage-status]").textContent())
        .toContain("Research projects could not be loaded");
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    } finally { researchVisible = true; await page.close(); }
  }, 90_000);

  it("protects pure projection and range commands with the browser session and exact sequence version", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Visual command authorization");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta echo foxtrot");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (!row || row.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing visual sequence");
    const slot = row.primaryVisualSequence.slots[0]!;
    const original = structuredClone(seeded.document);
    const body = {
      document: original, expectedSequenceVersion: row.primaryVisualSequence.version,
      command: { kind: "set_visual_range", blockId: row.id, slotId: slot.id,
        startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[2]!.id },
    };
    const proof = await page.evaluate(() => localStorage.getItem("vera.authoring.sessionProof"));
    for (const path of ["visual-command", "visual-preview", "projection"]) {
      const payload = path === "projection" ? { document: original } : body;
      const withoutSession = await fetch(`${origin}/authoring/${path}`, {
        method: "POST", headers: { "sec-fetch-site": "same-origin", "x-vera-authoring": "1", "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(withoutSession.status).toBe(401);
      const crossSite = await fetch(`${origin}/authoring/${path}`, {
        method: "POST", headers: { "sec-fetch-site": "cross-site", "origin": "https://untrusted.example",
          "x-vera-authoring": "1", "x-vera-session": proof!, "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(crossSite.status).toBe(403);
      expect((await appRequest(page, `/authoring/${path}`, "GET")).status).toBe(404);
    }
    const projection = await appRequest(page, "/authoring/projection", "POST", { document: original });
    expect(projection.status).toBe(200);
    expect((projection.body as { projection: { rows: Array<{ blockId: string }> } }).projection.rows[0]?.blockId).toBe(row.id);
    expect((await appRequest(page, "/authoring/visual-command", "POST", {
      ...body, command: { kind: "delete_slot", blockId: row.id, slotId: slot.id },
    })).status).toBe(400);

    const stale = await appRequest(page, "/authoring/visual-command", "POST", {
      ...body, expectedSequenceVersion: row.primaryVisualSequence.version + 1,
    });
    expect(stale.status).toBe(200);
    expect(stale.body).toMatchObject({ ok: false, document: original, diagnostics: [{ code: "SEQUENCE_VERSION_STALE" }] });
    const refused = await appRequest(page, "/authoring/visual-command", "POST", {
      ...body, command: { ...body.command, endTokenId: randomUUID() },
    });
    expect(refused.body).toMatchObject({ ok: false, document: original, diagnostics: [{ code: "RANGE_OUTSIDE_ROW" }] });
    const accepted = await appRequest(page, "/authoring/visual-command", "POST", body);
    expect(accepted.status).toBe(200);
    const result = accepted.body as { ok: boolean; document: ScriptDocumentV2; projection: {
      rows: Array<{ brackets: Array<{ slotId: string; endTokenIndexExclusive: number }> }>;
    } };
    expect(result.ok).toBe(true);
    expect(result.document).not.toEqual(original);
    expect(result.projection.rows[0]?.brackets).toEqual(expect.arrayContaining([
      expect.objectContaining({ slotId: slot.id, endTokenIndexExclusive: 3 }),
    ]));
    const preview = await appRequest(page, "/authoring/visual-preview", "POST", body);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ ok: true, document: result.document });
    // These two routes are pure: the browser must explicitly save a successful edit.
    const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect((saved.body as SavedDocument).document).toEqual(original);
    await page.close();
  }, 90_000);

  it("queues a visual intent against current tokens, saves one snapshot Undo and refuses without history", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Serialized visual edits");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta echo foxtrot");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const oldRow = seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (oldRow?.type !== "narration" || !oldRow.primaryVisualSequence) throw new Error("missing visual row");
    const originalVersion = oldRow.primaryVisualSequence.version;
    const slotId = oldRow.primaryVisualSequence.slots[0]!.id;
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let beganFirst: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { beganFirst = resolve; });
    await page.route("**/authoring/command", async (route) => {
      beganFirst();
      await gate;
      await route.continue();
    });
    await editor.fill("fresh alpha beta gamma delta echo foxtrot");
    await started;
    const pendingVisual = page.evaluate(async ({ rowId, slotId: visualSlot }) => {
      return await window.__veraVisualTest!.queueVisualCommand((document: ScriptDocumentV2) => {
        const row = document.activeDraft.blocks.find((block) => block.id === rowId);
        if (row?.type !== "narration") throw new Error("missing updated tokens");
        return { kind: "set_visual_range", blockId: rowId, slotId: visualSlot,
          startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[2]!.id };
      }, "Set visual range");
    }, { rowId: seeded.rowId, slotId });
    releaseFirst();
    expect(await pendingVisual).toBe(true);
    // The preceding retokenization also advances the sequence. The visual
    // edit must use that current revision, not the pre-typing revision.
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.version)
      .toBe(originalVersion + 2);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set visual range", "Edit narration"]);
    await expect.poll(async () => await page.evaluate((rowId) => {
      return window.__veraVisualTest!.projectedPrimaryRow(rowId)?.brackets[0]?.endTokenIndexExclusive;
    }, seeded.rowId)).toBe(3);

    const failed = await page.evaluate(async (rowId) => {
      return await window.__veraVisualTest!.queueVisualCommand({ kind: "set_visual_range", blockId: rowId, slotId: crypto.randomUUID(),
        startTokenId: crypto.randomUUID(), endTokenId: crypto.randomUUID() }, "Refused range");
    }, seeded.rowId);
    expect(failed).toBe(false);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set visual range", "Edit narration"]);
    await page.getByRole("button", { name: "Undo Set visual range" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.version)
      .toBe(originalVersion + 1);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Edit narration"]);
    await page.close();
  }, 90_000);

  it("draws model-projected cards: first OC after still is full, and only real returns are compact", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    for (const arrangement of ["after-still", "return", "different-shot"] as const) {
      const projectId = await createProject(page, origin, `Projected cards ${arrangement}`);
      const seeded = onCameraDocumentFixture(projectId, arrangement);
      await saveDocumentFixture(page, projectId, seeded.document);
      const result = await appRequest(page, "/authoring/projection", "POST", { document: seeded.document });
      expect(result.status).toBe(200);
      const projected = result.body as { projection: { rows: Array<{ blockId: string; renderable: boolean;
        cards: Array<{ kind: string; compact: boolean; slotId: string; startTokenIndex: number }> }> } };
      const modelCards = projected.projection.rows.find((row) => row.blockId === seeded.rowId);
      expect(modelCards?.renderable).toBe(true);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const stack = page.locator(`[data-row-id="${seeded.rowId}"] .visuals-list`);
      await expect.poll(async () => await stack.locator("[data-slot-id]").count()).toBe(modelCards?.cards.length);
      const visible = await stack.locator("[data-slot-id]").evaluateAll((items) => items.map((item) => ({
        slotId: (item as HTMLElement).dataset.slotId,
        compact: item.classList.contains("visual-return"),
      })));
      expect(visible).toEqual(modelCards?.cards.map((card) => ({ slotId: card.slotId, compact: card.compact })));
      if (arrangement === "after-still") {
        expect(await stack.locator(".visual-card").count()).toBe(2);
        expect(await stack.locator(".visual-card[data-kind='on-camera']").count()).toBe(1);
        expect(await stack.locator(".visual-return").count()).toBe(0);
        expect(modelCards?.cards[1]).toMatchObject({ kind: "on_camera", compact: false, startTokenIndex: 3 });
      } else if (arrangement === "return") {
        expect(await stack.locator(".visual-card[data-kind='on-camera']").count()).toBe(1);
        expect(await stack.locator(".visual-return[data-kind='on_camera']").innerText()).toContain("OC resumes");
      } else {
        expect(await stack.locator(".visual-card[data-kind='on-camera']").count()).toBe(2);
        expect(await stack.locator(".visual-return").count()).toBe(0);
      }
      // Visual-only rows and their thumbnail previews do not depend on narrated projection.
      expect(await page.locator('[data-row-kind="visual_only"] .visual-card').count()).toBe(2);
      expect(await page.locator('[data-row-kind="visual_only"] .visual-card__preview').count()).toBe(2);
    }
    await page.close();
  }, 90_000);

  it("stores per-passage Wide/Tight with one Undo, reload, and no-op refusal", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "On Camera framing controls");
    const seeded = onCameraDocumentFixture(projectId, "after-still");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const stack = page.locator(`[data-row-id="${seeded.rowId}"] .visuals-list`);
    const oc = stack.locator(`.visual-card[data-slot-id="${seeded.firstCameraSlotId}"]`);
    const wide = oc.getByRole("button", { name: "Wide" });
    const tight = oc.getByRole("button", { name: "Tight" });
    await tight.waitFor({ state: "visible" });
    expect(await wide.getAttribute("aria-pressed")).toBe("true");
    await tight.click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.slots.find((item) => item.id === seeded.firstCameraSlotId && item.kind === "content")
    ).toMatchObject({ payload: { kind: "on_camera", framing: "tight" } });
    expect(await tight.getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set On Camera Tight"]);
    await tight.click();
    await expect.poll(async () => await page.locator("#save-status").textContent()).toContain("already Tight");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set On Camera Tight"]);
    await page.getByRole("button", { name: "Undo Set On Camera Tight" }).click();
    await expect.poll(async () => await wide.getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    await tight.click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.slots.find((item) => item.id === seeded.firstCameraSlotId && item.kind === "content")
    ).toMatchObject({ payload: { kind: "on_camera", framing: "tight" } });
    await page.reload();
    await expect.poll(async () => await stack.locator('.visual-card__framing-choice[aria-pressed="true"]').textContent()).toBe("Tight");
    await page.close();
  }, 90_000);

  it("#1963 frames a run of words as Wide, Tight, Wide with one Undo, reload and the same cards on both pages", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Wide and Tight in one passage");
    const seeded = onCameraDocumentFixture(projectId, "after-still");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const cards = page.locator(`[data-row-id="${seeded.rowId}"] .visuals-list .visual-card__framing-choice[aria-pressed="true"]`);
    const stored = async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.slots
      .flatMap((slot) => slot.kind === "content" && slot.payload.kind === "on_camera"
        ? [`${slot.payload.framing ?? "unset"}${slot.payload.framingBy ? " by VERA" : ""}`] : []);
    await expect.poll(() => cards.allTextContents()).toEqual(["Wide"]);
    // The passage is words three to eight; the run is words five and six.
    const setTight = () => page.evaluate(async (rowId) => await window.__veraVisualTest!.queueVisualCommand((document: ScriptDocumentV2) => {
      const row = document.activeDraft.blocks.find((block) => block.id === rowId);
      if (row?.type !== "narration") throw new Error("missing row");
      return { kind: "set_on_camera_framing_range", blockId: rowId,
        startTokenId: row.tokens[5]!.id, endTokenId: row.tokens[6]!.id, framing: "tight" };
    }, "Set words Tight"), seeded.rowId);
    expect(await setTight()).toBe(true);
    const split = ["wide by VERA", "tight", "wide by VERA"];
    await expect.poll(stored).toEqual(split);
    await expect.poll(() => cards.allTextContents()).toEqual(["Wide", "Tight", "Wide"]);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set words Tight"]);
    await page.getByRole("button", { name: "Undo Set words Tight" }).click();
    await expect.poll(stored).toEqual(["unset"]);
    await expect.poll(() => cards.allTextContents()).toEqual(["Wide"]);
    // This page has no Redo (/next/ does); the same choice again writes the same pieces.
    expect(await setTight()).toBe(true);
    await expect.poll(stored).toEqual(split);
    await page.reload();
    await expect.poll(() => cards.allTextContents()).toEqual(["Wide", "Tight", "Wide"]);

    await page.goto(`${origin}/next/?project=${projectId}`);
    await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
    const drawn = page.locator(`[data-z20-block="${seeded.rowId}"] [data-z30-card]`);
    expect(await drawn.evaluateAll((nodes) => nodes.map((node) =>
      [node.getAttribute("data-z30-framing"), node.getAttribute("data-next-card-start"), node.getAttribute("data-z30-end")])))
      .toEqual([["wide", "3", "5"], ["tight", "5", "7"], ["wide", "7", "9"]]);
    if (process.env.VERA_DESIGN_EVIDENCE_DIR) {
      await page.locator(`[data-z20-block="${seeded.rowId}"]`).screenshot({ path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, "1963-wide-tight-wide.png") });
    }

    // The card's own control changes the same saved framing: Wide on the Tight piece makes one Wide passage again.
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(() => cards.allTextContents()).toEqual(["Wide", "Tight", "Wide"]);
    await page.locator(`[data-row-id="${seeded.rowId}"] .visuals-list .visual-card`, { has: page.locator('[data-visual-framing="tight"][aria-pressed="true"]') })
      .getByRole("button", { name: "Wide" }).click();
    await expect.poll(stored).toEqual(["wide by VERA", "wide", "wide by VERA"]);
    await expect.poll(() => cards.allTextContents()).toEqual(["Wide"]);
    await page.close();
  }, 90_000);

  it("updates projected OC coverage after a range change without manufacturing a compact return", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Uncovered words get OC");
    const seeded = onCameraDocumentFixture(projectId, "after-still");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator(`[data-row-id="${seeded.rowId}"]`).waitFor({ state: "visible" });
    const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
    if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing narration row");
    const still = row.primaryVisualSequence.slots[0]!;
    const rangeAccepted = await page.evaluate(async ({ rowId, slotId, first, last }) =>
      await window.__veraVisualTest!.queueVisualCommand({
        kind: "set_visual_range", blockId: rowId, slotId, startTokenId: first, endTokenId: last,
      }, "Set visual range"), {
      rowId: seeded.rowId, slotId: still.id, first: row.tokens[0]!.id, last: row.tokens[1]!.id,
    });
    expect(rangeAccepted).toBe(true);
    const stack = page.locator(`[data-row-id="${seeded.rowId}"] .visuals-list`);
    await expect.poll(async () => await stack.locator("[data-slot-id]").count()).toBe(2);
    expect(await stack.locator(".visual-card[data-kind='on-camera']").count()).toBe(1);
    expect(await stack.locator(".visual-return").count()).toBe(0);
    await expect.poll(async () => await page.evaluate((rowId) =>
      window.__veraVisualTest!.projectedPrimaryRow(rowId)?.brackets[0]?.endTokenIndexExclusive, seeded.rowId)).toBe(2);
    await page.getByRole("button", { name: "Undo Set visual range" }).click();
    await expect.poll(async () => await page.evaluate((rowId) =>
      window.__veraVisualTest!.projectedPrimaryRow(rowId)?.brackets[0]?.endTokenIndexExclusive, seeded.rowId)).toBe(3);
    await page.close();
  }, 90_000);

  it("discards a delayed projection from before a visual edit", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Stale projection test");
    const seeded = editableDocumentFixture(projectId, "one two three four five six");
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    let releaseOld: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { releaseOld = resolve; });
    let oldStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { oldStarted = resolve; });
    let first = true;
    await page.route("**/authoring/projection", async (route) => {
      if (first) { first = false; oldStarted(); await gate; }
      await route.continue();
    });
    await page.goto(`${origin}/classic?project=${projectId}`);
    await started;
    const slotId = (seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId) as
      Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }>).primaryVisualSequence!.slots[0]!.id;
    const ok = await page.evaluate(async ({ rowId, slotId: id }) => {
      return await window.__veraVisualTest!.queueVisualCommand((doc: ScriptDocumentV2) => {
        const row = doc.activeDraft.blocks.find((block) => block.id === rowId);
        if (row?.type !== "narration") throw new Error("missing row");
        return { kind: "set_visual_range", blockId: rowId, slotId: id,
          startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[2]!.id };
      }, "Set visual range");
    }, { rowId: seeded.rowId, slotId });
    expect(ok).toBe(true);
    const oldResponse = page.waitForResponse((response) => response.url().endsWith("/authoring/projection"));
    releaseOld();
    expect((await oldResponse).status()).toBe(200);
    await expect.poll(async () => await page.evaluate((rowId) => {
      return window.__veraVisualTest!.projectedPrimaryRow(rowId)?.brackets[0]?.endTokenIndexExclusive;
    }, seeded.rowId)).toBe(3);
    await page.close();
  }, 90_000);

  it("shows the latest build's music warnings in the authoring view", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Music warning report");
    const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
    const document = (saved.body as SavedDocument).document;
    const publish = async (buildId: string, musicWarnings: unknown[], builtAt: string) => await fetch(
      `${origin}/v1/projects/${projectId}/music-warnings`,
      { method: "POST", headers: { Authorization: `Bearer ${authoringToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, documentId: document.id, documentDigest: sha256CanonicalJson(document),
          buildId, builtAt, musicWarnings }) },
    );
    const firstBuild = randomUUID();
    expect((await publish(firstBuild, [
      { code: "MUSIC_SOURCE_SHORTER", message: "ambient.wav ends before the selected rows; no loop was used." },
      { code: "SPEECH_OVER_NARRATION", message: "Speech clip.wav plays over narration." },
    ], "2025-01-01T00:00:00.000Z")).status).toBe(201);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await expect.poll(async () => await page.locator("#music-warning-status").textContent())
      .toContain(firstBuild.slice(0, 8));
    await expect.poll(async () => await page.locator("#music-warning-list").textContent())
      .toContain("Sound ends early");
    await expect.poll(async () => await page.locator("#music-warning-list").textContent())
      .toContain("ambient.wav ends before the selected rows");
    await expect.poll(async () => await page.locator("#music-warning-list").textContent())
      .toContain("Speech over narration: Speech clip.wav plays over narration.");

    const latestBuild = randomUUID();
    expect((await publish(latestBuild, [], "2025-01-01T00:00:01.000Z")).status).toBe(201);
    await page.reload();
    await expect.poll(async () => await page.locator("#music-warning-status").textContent())
      .toContain(latestBuild.slice(0, 8));
    await expect.poll(async () => await page.locator("#music-warning-status").textContent())
      .toContain("no sound warnings");
    expect(await page.locator("#music-warning-list li").count()).toBe(0);
    await page.close();
  }, 90_000);

  it("renders projected cue order and a genuine compact return, with no OC actions or phantom return", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Projected cue order");
    const seeded = documentFixture(projectId);
    const original = JSON.parse(readFileSync(RETURN_FIXTURE, "utf8")) as { document: ScriptDocumentV2 };
    seeded.document.activeDraft.blocks[0] = structuredClone(original.document.activeDraft.blocks[0]!);
    const first = seeded.document.activeDraft.blocks[0];
    if (first?.type !== "narration" || first.primaryVisualSequence?.slots[0]?.kind !== "content" ||
        first.primaryVisualSequence.slots[0].payload.kind !== "visual") throw new Error("missing first cue");
    first.primaryVisualSequence.slots[0].payload.pictureKind = "image";
    first.primaryVisualSequence.slots[0].payload.sourceUsage = null;
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator('[data-row-kind="narration"]').first();
    await expect.poll(() => row.locator(".visual-card__type").allTextContents())
      .toEqual(["Still image", "On Camera", "Footage"]);
    await expect.poll(() => row.locator(".visual-return").allTextContents())
      .toEqual(["↩ Still image resumes"]);
    expect(await row.locator('.visual-card[data-kind="on-camera"] [data-visual-action-trigger]').count()).toBe(0);
    expect(await row.locator('.visual-return [data-visual-action-trigger]').count()).toBe(0);
    await page.reload();
    await expect.poll(() => row.locator(".visual-card__type").allTextContents())
      .toEqual(["Still image", "On Camera", "Footage"]);
    await page.close();
  }, 90_000);

  it("shows existing footage, still, web capture and graphic cards with sample preview tiles", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Stored media kind cards");
    const seeded = documentFixture(projectId);
    const visualOnly = seeded.document.activeDraft.blocks.find((block) => block.type === "visual_only");
    if (!visualOnly || visualOnly.type !== "visual_only" || !visualOnly.additionalVisuals) {
      throw new Error("missing visual-only fixture");
    }
    for (const source of [CAPTURE_FIXTURE, GRAPHIC_FIXTURE]) {
      const fixture = JSON.parse(readFileSync(source, "utf8")) as { document: ScriptDocumentV2 };
      const block = fixture.document.activeDraft.blocks.find((item) => item.type === "visual_only");
      if (!block || block.type !== "visual_only") throw new Error("missing saved media fixture");
      visualOnly.additionalVisuals.push({ payload: { ...block.payload, payloadId: randomUUID() },
        visualOnlyTiming: { kind: "visual_only" } });
    }
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const cards = page.locator('[data-row-kind="visual_only"] .visual-card');
    await expect.poll(() => cards.locator(".visual-card__type").allTextContents())
      .toEqual(["Still image", "Footage", "Web capture", "Graphic"]);
    expect(await cards.locator(".visual-card__image .visual-art").count()).toBe(4);
    expect(await cards.locator("[data-visual-action-trigger]").count()).toBe(0);
    await page.close();
  }, 90_000);

  it("cycles repeated footage uses from the card without changing the saved script", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 420 });
    const projectId = await createProject(page, origin, "Footage use shortcuts");
    const seeded = documentFixture(projectId);
    const visualIndex = seeded.document.activeDraft.blocks.findIndex((block) => block.type === "visual_only");
    if (visualIndex < 0) throw new Error("missing saved visual-only fixture");
    const uses = [
      researchOccurrence(710020, false),
      researchOccurrence(710030, false),
      researchOccurrence(710040, false),
      researchOccurrence(710050, false),
    ];
    const singleClip = uses[3]!.researchClip;
    if (!singleClip) throw new Error("missing single-use Research clip snapshot");
    singleClip.clipId = researchId(710099);
    singleClip.video.title = "Single-use source";
    uses.forEach((row, index) => { row.orderKey = index === 0 ? "z" : `z${index}`; });
    seeded.document.activeDraft.blocks.splice(visualIndex, 1, ...uses);
    await saveDocumentFixture(page, projectId, seeded.document);
    const savedBefore = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect(savedBefore.status).toBe(200);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);

    const cards = page.locator("#script-rows [data-row-kind='visual_only'] .visual-card[data-footage-placement]");
    await expect.poll(() => cards.count()).toBe(4);
    const renderedRowIds = await cards.evaluateAll((items) => items.map((card) =>
      card.closest("[data-row-id]")?.getAttribute("data-row-id")));
    expect(renderedRowIds).toEqual(uses.map((row) => row.id));
    expect(new Set(renderedRowIds).size).toBe(4);
    const first = cards.nth(0).locator("[data-footage-use]");
    const second = cards.nth(1).locator("[data-footage-use]");
    const third = cards.nth(2).locator("[data-footage-use]");
    const singleUse = cards.nth(3);
    for (const [card, button, ordinal, action] of [
      [cards.nth(0), first, 1, "Next use"],
      [cards.nth(1), second, 2, "Next use"],
      [cards.nth(2), third, 3, "Back to use 1"],
    ] as const) {
      expect(await card.locator(".visual-card__footage-use").innerText()).toContain(`Use ${ordinal} of 3`);
      expect(await card.locator(".visual-card__footage-use").innerText()).toContain(action);
      expect(await button.getAttribute("aria-label")).toMatch(
        new RegExp(`^Use ${ordinal} of 3\\. ${action}(?:, row \\d+)?$`, "u"),
      );
      expect(await button.evaluate((element) => element instanceof HTMLButtonElement && element.type === "button"))
        .toBe(true);
    }
    expect(await singleUse.locator("[data-footage-use]").count()).toBe(0);

    await cards.nth(0).scrollIntoViewIfNeeded();
    const firstBox = await cards.nth(0).boundingBox();
    if (!firstBox) throw new Error("first footage use is not rendered");
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    await page.evaluate(({ top, height, viewport }) => {
      window.scrollBy(0, top + height - viewport + 1);
    }, { top: firstBox.y, height: firstBox.height, viewport: viewportHeight });
    const offscreenBox = await cards.nth(1).boundingBox();
    if (!offscreenBox) throw new Error("second footage use is not rendered");
    expect(offscreenBox.y >= viewportHeight || offscreenBox.y + offscreenBox.height <= 0).toBe(true);

    await first.click();
    await expect.poll(() => cards.nth(1).evaluate((card) =>
      card.classList.contains("visual-card--footage-use-target"))).toBe(true);
    await expect.poll(() => second.evaluate((button) => button === document.activeElement)).toBe(true);
    await expect.poll(async () => {
      const box = await cards.nth(1).boundingBox();
      return box !== null && box.y >= 0 && box.y + box.height <= viewportHeight;
    }).toBe(true);
    await page.evaluate(() => window.__veraVisualTest!.renderEditor());
    expect(await second.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await cards.nth(1).evaluate((card) =>
      card.classList.contains("visual-card--footage-use-target"))).toBe(true);
    await second.press("Enter");
    await expect.poll(() => cards.nth(2).evaluate((card) =>
      card.classList.contains("visual-card--footage-use-target"))).toBe(true);
    await expect.poll(() => third.evaluate((button) => button === document.activeElement)).toBe(true);
    await third.press("Space");
    await expect.poll(() => cards.nth(0).evaluate((card) =>
      card.classList.contains("visual-card--footage-use-target"))).toBe(true);
    await expect.poll(() => first.evaluate((button) => button === document.activeElement)).toBe(true);

    const savedAfter = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect(savedAfter).toEqual(savedBefore);
    expect(await page.locator("#undo-history li").allTextContents())
      .toEqual(["Nothing to undo in this session"]);
    await page.close();
  }, 90_000);

  it("changes type, reports dropped media, deletes the final cue, and undoes and reloads each saved edit", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Visual card changes");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const menu = async () => {
      await row.getByRole("button", { name: /^Visual actions for /u }).first().click();
    };
    await menu();
    await expect.poll(() => row.getByRole("menuitem", { name: "Change type" }).isVisible()).toBe(true);
    await row.getByRole("menuitem", { name: "Change type" }).press("Escape");
    await expect.poll(() => row.getByRole("menuitem", { name: "Change type" }).isVisible()).toBe(false);
    await expect.poll(() => row.getByRole("button", { name: /^Visual actions for /u }).first()
      .evaluate((node) => node === document.activeElement)).toBe(true);
    await menu();
    await row.getByRole("menuitem", { name: "Change type" }).click();
    await row.getByRole("menu", { name: "Change visual type" }).getByRole("menuitem", { name: "Need to Find" }).click();
    const payload = async () => {
      const slot = (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.slots[0];
      return slot?.kind === "content" ? slot.payload : null;
    };
    await expect.poll(payload)
      .toMatchObject({ kind: "visual", pictureKind: "unresolved_visual" });
    await expect.poll(() => page.locator("#save-status").textContent()).toContain("dropped");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Change visual type"]);
    await page.getByRole("button", { name: "Undo Change visual type" }).click();
    await expect.poll(payload)
      .toMatchObject({ kind: "visual", pictureKind: "clip" });
    await menu();
    await row.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect.poll(() => row.locator('.visual-card[data-kind="undefined"]').count()).toBe(1);
    const afterDelete = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(afterDelete?.primaryVisualSequence?.slots[0]?.kind).toBe("content");
    if (afterDelete?.primaryVisualSequence?.slots[0]?.kind === "content") {
      expect(afterDelete.primaryVisualSequence.slots[0].payload.kind).toBe("undefined");
    }
    expect(await row.locator(".visual-card__type").allTextContents()).toEqual(["Visual undefined"]);
    await page.getByRole("button", { name: "Undo Delete visual" }).click();
    await expect.poll(() => row.locator(".visual-card__type").allTextContents()).toEqual(["Footage"]);
    await page.reload();
    await expect.poll(() => row.locator(".visual-card__type").allTextContents()).toEqual(["Footage"]);
    await page.close();
  }, 90_000);

  it("preserves saved 0% hover and keyboard previews and 50/100 image scaling", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Zero thumbnail previews");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const card = page.locator(`[data-row-id="${seeded.rowId}"] .visual-card`).first();
    const thumb = card.locator(".visual-card__image");
    const width = async () => await thumb.evaluate((node) => node.getBoundingClientRect().width);
    await setSlider(page, "#thumbnail-size", 50);
    const halfWidth = await width();
    expect(halfWidth).toBeGreaterThan(0);
    await setSlider(page, "#thumbnail-size", 100);
    await expect.poll(width).toBeGreaterThan(halfWidth);
    await setSlider(page, "#thumbnail-size", 0);
    await page.reload();
    expect(await page.locator("#thumbnail-size").inputValue()).toBe("0");
    await expect.poll(width).toBe(0);
    await card.hover();
    await card.locator(".visual-card__preview").waitFor({ state: "visible" });
    await page.mouse.move(0, 0);
    await card.locator(".visual-card__preview").waitFor({ state: "hidden" });
    await card.focus();
    await card.locator(".visual-card__preview").waitFor({ state: "visible" });
    await card.press("Tab");
    await card.locator(".visual-card__preview").waitFor({ state: "hidden" });
    expect(await card.locator("[data-visual-action-trigger]").count()).toBe(1);
    // Other cases in this suite share the same browser profile and expect the
    // initial 22% preference. The saved-0% reload is already asserted above.
    await setSlider(page, "#thumbnail-size", 22);
    await page.close();
  }, 90_000);

  it("flashes the existing cue gold when a selected-word Add moves it later in the projected order", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Visual cue reorder flash");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    const source = seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (source?.type !== "narration" || source.primaryVisualSequence?.slots[0]?.kind !== "content") {
      throw new Error("missing original cue");
    }
    const originalSlotId = source.primaryVisualSequence.slots[0].id;
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    await selectText(row.locator("[data-narration-editor]"), 0, 5);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menu", { name: "Visual type" }).getByRole("menuitem", { name: "Need to Find" }).click();
    await expect.poll(() => row.locator(".visual-card__type").allTextContents())
      .toEqual(["Need to find", "Footage"]);
    await expect.poll(() => row.locator(`.visual-card[data-slot-id="${originalSlotId}"]`)
      .getAttribute("class")).toContain("visual-card--moved");
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.slots.length).toBeGreaterThan(1);
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#767 saves exact still music matches, fallback and Undo at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      try {
        const projectId = await createProject(page, origin, "Still music lifecycle");
        const { document } = JSON.parse(readFileSync(VISUAL_ONLY_FIXTURE, "utf8")) as { document: ScriptDocumentV2 };
        const first = document.activeDraft.blocks[0];
        if (first?.type !== "visual_only") throw new Error("missing still");
        const clone = (orderKey: string) => ({
          ...structuredClone(first), id: randomUUID(), orderKey,
          payload: { ...first.payload, payloadId: randomUUID() },
        });
        const multi = clone("a1");
        multi.visualOnlyTiming.durationOverrideMs = 5500;
        const outside = clone("a2");
        document.activeDraft.blocks.push(multi, outside);
        await saveDocumentFixture(page, projectId, document);
        await exposeVisualTestApi(page);
        await page.goto(`${origin}/classic?project=${projectId}`);
        const saved = async () => {
          const result = await appRequest(page, `/authoring/projects/${projectId}/document`);
          expect(result.status).toBe(200);
          return result.body as SavedDocument;
        };
        const timing = async (id: string) => {
          const row = (await saved()).document.activeDraft.blocks.find((block) => block.id === id);
          return row?.type === "visual_only" ? row.visualOnlyTiming : null;
        };
        const card = (id: string) => page.locator(`[data-row-id="${id}"] .visual-card`);
        const match = (row: typeof first) => card(row.id).locator(`[data-audio-match="${row.payload.payloadId}"]`);
        const fixed = (row: typeof first) => card(row.id).locator(`[data-visual-hold="${row.payload.payloadId}"]`);
        const matched = (row: typeof first) => card(row.id).locator(`[data-matched-hold="${row.payload.payloadId}"]`);
        await fixed(first).waitFor({ state: "visible" });
        const initialHold = await fixed(first).inputValue();
        expect(await match(first).count()).toBe(0);
        expect(await fixed(multi).inputValue()).toBe("5.5");
        const cue = (rowId: string, duration: number) => ({
          id: randomUUID(), startRowId: rowId, endRowId: rowId,
          source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
            contentHash: `sha256:${"b".repeat(64)}` },
          settings: { gainDb: -12 },
          timing: { sourceInFrame: 12, sourceOutFrame: 12 + duration,
            timelineIn: { kind: "row_edge" as const, blockId: rowId, edge: "start" as const } },
        });
        const one = cue(first.id, 72);
        const a = cue(multi.id, 96);
        const b = cue(multi.id, 144);
        // Seed saved cues; the source picker belongs to #764.
        const beforeCues = await saved();
        await saveDocumentFixture(page, projectId, { ...beforeCues.document, rowAudioSpans: [one, a, b] });
        await page.reload();
        await match(first).waitFor({ state: "visible" });
        expect(await fixed(first).inputValue()).toBe(initialHold);
        expect(await fixed(multi).inputValue()).toBe("5.5");
        expect(await match(outside).count()).toBe(0);
        expect(await match(first).isChecked()).toBe(false);
        expect(await match(multi).locator("option").evaluateAll(options =>
          options.map(option => (option as HTMLOptionElement).value))).toEqual(["", a.id, b.id]);
        await match(first).check();
        await expect.poll(() => timing(first.id)).toMatchObject({
          durationOverrideMs: 4000, matchAudioDuration: { cueId: one.id },
        });
        await expect.poll(() => matched(first).inputValue()).toBe("72");
        expect(await matched(first).evaluate(node => (node as HTMLInputElement).readOnly)).toBe(true);
        await match(multi).selectOption(b.id);
        await expect.poll(() => timing(multi.id)).toMatchObject({
          durationOverrideMs: 5500, matchAudioDuration: { cueId: b.id },
        });
        await expect.poll(() => matched(multi).inputValue()).toBe("144");
        expect(await matched(multi).evaluate(node => (node as HTMLInputElement).readOnly)).toBe(true);
        expect((await saved()).document.rowAudioSpans).toEqual([one, a, b]);
        expect((await saved()).document.activeDraft.blocks[2]).toEqual(outside);
        await page.reload();
        await expect.poll(() => match(multi).inputValue()).toBe(b.id);
        expect(await match(first).isChecked()).toBe(true);
        expect(await matched(multi).inputValue()).toBe("144");
        await match(multi).selectOption("");
        await expect.poll(() => timing(multi.id)).toEqual({ kind: "visual_only", durationOverrideMs: 5500 });
        await expect.poll(() => fixed(multi).inputValue()).toBe("5.5");
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("restored the fixed hold");
        await page.getByRole("button", { name: "Undo Clear audio duration match" }).click();
        await expect.poll(() => timing(multi.id)).toMatchObject({ matchAudioDuration: { cueId: b.id } });
        await expect.poll(() => matched(multi).inputValue()).toBe("144");
        // Real serialized command; no duplicate removal UI before #764 lands.
        const remove = await page.evaluate(cueId => window.__veraVisualTest!.queueCommand(
          { kind: "delete_row_audio_span", cueId }, "Remove music cue", { structural: true }), b.id);
        expect(remove).toBe(true);
        await expect.poll(() => timing(multi.id)).toEqual({ kind: "visual_only", durationOverrideMs: 5500 });
        await expect.poll(() => fixed(multi).inputValue()).toBe("5.5");
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("Removed the music cue");
        expect((await saved()).document.rowAudioSpans).toEqual([one, a]);
        await page.getByRole("button", { name: "Undo Remove music cue" }).click();
        await expect.poll(() => timing(multi.id)).toMatchObject({ matchAudioDuration: { cueId: b.id } });
        expect((await saved()).document.rowAudioSpans).toEqual([one, a, b]);
        await match(first).uncheck();
        await expect.poll(() => timing(first.id)).toEqual({ kind: "visual_only", durationOverrideMs: 4000 });
        await expect.poll(() => fixed(first).inputValue()).toBe("4.0");
        await page.reload();
        await expect.poll(() => fixed(first).inputValue()).toBe("4.0");
        expect(await match(multi).inputValue()).toBe(b.id);
      } finally {
        await page.close();
      }
    }, 120_000,
  );

  it("#725 shows implicit Hold, preserves it on append and saves, builds and undoes an edited Hold", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const { document, dependencies } = JSON.parse(readFileSync(VISUAL_ONLY_FIXTURE, "utf8")) as {
      document: ScriptDocumentV2; dependencies: CompilerDependenciesV2;
    };
    document.projectId = randomUUID();
    const rowModel = document.activeDraft.blocks[0];
    if (rowModel?.type !== "visual_only") throw new Error("legacy still fixture is incomplete");
    // A nonstandard project setting proves that rendering and commands consult the saved value.
    dependencies.authoringDefaults.visualOnlyStillDurationMs = 3200;
    await page.goto(origin + "/classic");
    const created = await appRequest(page, "/authoring/projects", "POST", {
      projectId: document.projectId, title: document.title, clientRequestId: randomUUID(), document,
      settings: {
        schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: document.projectId,
        version: 1, settingsHash: dependencies.authoringDefaults.settingsHash, visualOnlyStillDurationMs: 3200,
      },
    });
    expect(created.status).toBe(201);
    await page.goto(`${origin}/classic?project=${document.projectId}`);
    const row = page.locator(`[data-row-id="${rowModel.id}"]`);
    const holds = row.locator(".visual-card__hold-input");
    const holdValues = () => holds.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    const saved = async () => {
      const response = await appRequest(page, `/authoring/projects/${document.projectId}/document`);
      expect(response.status).toBe(200);
      return (response.body as SavedDocument).document;
    };
    const savedHolds = async () => {
      const current = (await saved()).activeDraft.blocks[0];
      return current?.type === "visual_only"
        ? [current, ...(current.additionalVisuals ?? [])].map((item) => item.visualOnlyTiming.durationOverrideMs)
        : [];
    };

    await expect.poll(holdValues).toEqual(["3.2"]);
    await row.getByRole("button", { name: "+ Visual" }).click();
    await row.getByRole("menuitem", { name: "Onscreen Placeholder" }).click();
    await expect.poll(holdValues).toEqual(["3.2", "4.0"]);
    await expect.poll(savedHolds).toEqual([3200, 4000]);
    await holds.nth(1).fill("6");
    await holds.nth(1).press("Enter");
    await expect.poll(savedHolds).toEqual([3200, 6000]);
    const savedDocument = await saved();
    dependencies.document.projectId = savedDocument.projectId;
    const built = compileTimelineV2(savedDocument, dependencies);
    expect(built.ok, JSON.stringify(built)).toBe(true);
    if (built.ok) expect(built.manifest.events.find((event) => event.kind === "placeholder")?.recordRange)
      .toEqual({ startFrame: 80, endFrame: 230 });
    await page.getByRole("button", { name: "Undo Set visual hold" }).click();
    await expect.poll(savedHolds).toEqual([3200, 4000]);
    await page.reload();
    await expect.poll(holdValues).toEqual(["3.2", "4.0"]);
    await page.close();
  }, 90_000);

  it("#748 shows the project default Hold in a saved row without writing it", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const { document, dependencies } = JSON.parse(readFileSync(VISUAL_ONLY_FIXTURE, "utf8")) as {
        document: ScriptDocumentV2; dependencies: CompilerDependenciesV2;
      };
      document.id = randomUUID();
      document.projectId = randomUUID();
      const draft = document.activeDraft.blocks[0];
      if (draft?.type !== "visual_only") throw new Error("missing still fixture");
      const implicit = structuredClone(draft);
      implicit.id = randomUUID();
      implicit.orderKey = "a1";
      implicit.payload.payloadId = randomUUID();
      const explicit = structuredClone(implicit);
      explicit.id = randomUUID();
      explicit.orderKey = "a2";
      explicit.payload.payloadId = randomUUID();
      explicit.visualOnlyTiming.durationOverrideMs = 5600;
      document.activeDraft.blocks.push(implicit, explicit);
      const parked = applyRowEditV2(document, document.rowEditRevision ?? 0, {
        kind: "stash_rows", rowIds: [implicit.id, explicit.id], bundleId: randomUUID(),
      });
      expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
      await page.goto(origin + "/classic");
      const created = await appRequest(page, "/authoring/projects", "POST", {
        projectId: document.projectId, title: document.title, clientRequestId: randomUUID(), document: parked.document,
        settings: {
          schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: document.projectId,
          version: 1, settingsHash: dependencies.authoringDefaults.settingsHash, visualOnlyStillDurationMs: 3200,
        },
      });
      expect(created.status).toBe(201);
      const saved = async () => {
        const response = await appRequest(page, `/authoring/projects/${document.projectId}/document`);
        expect(response.status).toBe(200);
        return response.body as SavedDocument;
      };
      const baseline = await saved();
      const savedRow = (id: string) => baseline.document.stash?.flatMap((bundle) => bundle.rows)
        .find((row) => row.id === id);
      const implicitRow = savedRow(implicit.id);
      if (implicitRow?.type !== "visual_only") throw new Error("missing saved still");
      expect(implicitRow.visualOnlyTiming.durationOverrideMs).toBeUndefined();
      expect(savedRow(explicit.id)).toMatchObject({ visualOnlyTiming: { durationOverrideMs: 5600 } });

      await page.goto(`${origin}/classic?project=${document.projectId}`);
      const draftHold = page.locator(`#script-rows [data-row-id="${draft.id}"] .visual-card__hold-input`);
      await expect.poll(() => draftHold.inputValue()).toBe("3.2");
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      const dialog = page.locator(".stash-row-editor");
      for (const [id, expected] of [[implicit.id, "3.2"], [explicit.id, "5.6"]]) {
        await page.locator(`[data-stash-row-id="${id}"]`).getByRole("button", { name: "Edit saved row…" }).click();
        const hold = dialog.locator(`[data-row-id="${id}"] .visual-card__hold-input`);
        await expect.poll(() => hold.inputValue()).toBe(expected);
        expect(await saved()).toEqual(baseline);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        expect(await saved()).toEqual(baseline);
      }
      expect(await draftHold.inputValue()).toBe("3.2");
    } finally {
      await page.close();
    }
  }, 90_000);

  it("#746 reloads an inherited still, moves it to narration, attaches and undoes without losing provenance", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = randomUUID();
    const seeded = draggableVisualFixture(projectId);
    const { document: legacy, dependencies } = JSON.parse(readFileSync(VISUAL_ONLY_FIXTURE, "utf8")) as {
      document: ScriptDocumentV2; dependencies: CompilerDependenciesV2;
    };
    const still = legacy.activeDraft.blocks[0];
    if (still?.type !== "visual_only") throw new Error("missing legacy still");
    still.id = randomUUID();
    still.orderKey = "z";
    still.payload.payloadId = randomUUID();
    const legacyIndex = seeded.document.activeDraft.blocks.findIndex(block => block.type === "visual_only");
    if (legacyIndex < 0) throw new Error("missing wordless fixture row");
    seeded.document.activeDraft.blocks[legacyIndex] = still;
    await page.goto(origin + "/classic");
    const created = await appRequest(page, "/authoring/projects", "POST", {
      projectId, title: seeded.document.title, clientRequestId: randomUUID(), document: seeded.document,
      settings: {
        schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId,
        version: 1, settingsHash: dependencies.authoringDefaults.settingsHash, visualOnlyStillDurationMs: 3200,
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const source = page.locator(`[data-row-id="${still.id}"]`);
    const target = page.locator(`[data-row-id="${seeded.targetId}"]`);
    const card = source.locator(`.visual-card[data-payload-id="${still.payload.payloadId}"]`);
    const saved = async () => {
      const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
      expect(response.status).toBe(200);
      return (response.body as SavedDocument).document;
    };
    const sourceRow = async () => (await saved()).activeDraft.blocks.find(row => row.id === still.id);
    const marked = { payload: still.payload, visualOnlyTiming: {
      kind: "visual_only", durationOverrideMs: 3200, systemPreservedDefaultHold: true,
    } };
    const waiting = async () => {
      const row = (await saved()).activeDraft.blocks.find(item => item.id === seeded.targetId);
      return row?.type === "narration" ? row.unattachedVisuals?.find(item => item.payload.payloadId === still.payload.payloadId) : undefined;
    };
    await expect.poll(() => source.locator(".visual-card__hold-input").inputValue()).toBe("3.2");
    await source.getByRole("button", { name: "+ Visual" }).click();
    await source.getByRole("menuitem", { name: "Onscreen Placeholder" }).click();
    await expect.poll(sourceRow).toMatchObject(marked);
    await page.reload();
    await expect.poll(() => source.locator(".visual-card__hold-input").count()).toBe(2);
    expect(await source.locator(".visual-card__hold-input").first().inputValue()).toBe("3.2");
    await card.dragTo(target.locator(".visuals-cell"), {
      sourcePosition: { x: 12, y: 12 }, targetPosition: { x: 110, y: 45 },
    });
    const payload = { ...still.payload, sourceUsage: null };
    await expect.poll(waiting).toMatchObject({ payload });
    await expect.poll(sourceRow).toMatchObject({ visualOnlyTiming: { durationOverrideMs: 4000 } });
    const slotId = (await waiting())!.slotId;
    await target.locator(`.visual-card[data-slot-id="${slotId}"] [data-attach-visual]`).click();
    await selectText(target.locator("[data-narration-editor]"), seeded.targetTokenRange.start, seeded.targetTokenRange.end);
    await target.getByRole("button", { name: "Attach visual", exact: true }).click();
    await expect.poll(waiting).toBeUndefined();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.targetId))
      ?.primaryVisualSequence?.slots.find(item => item.id === slotId)).toMatchObject({ payload });
    await page.getByRole("button", { name: "Undo Attach visual" }).click();
    await expect.poll(waiting).toMatchObject({ slotId, payload });
    await page.getByRole("button", { name: "Undo Move visual" }).click();
    await expect.poll(sourceRow).toMatchObject(marked);
    await expect.poll(waiting).toBeUndefined();
    await page.reload();
    await expect.poll(sourceRow).toMatchObject(marked);
    await expect.poll(() => card.count()).toBe(1);
    await page.close();
  }, 90_000);

  it("#970 offers Wall of Text only on true empty rows without transition intent", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Wall of Text menu");
      const { document } = documentFixture(projectId);
      const narrated = document.activeDraft.blocks.find((row) => row.type === "narration");
      const ordinary = document.activeDraft.blocks.find((row) => row.type === "visual_only");
      if (!narrated || !ordinary) throw new Error("Missing fixture rows");
      const blank = (orderKey: string): typeof narrated => ({
        type: "narration", id: randomUUID(), orderKey, version: 1, state: "active",
        timingPolicy: "narration_spine", text: "", tokens: [], notes: [], overlayEvents: [],
        primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
          id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
          boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
          payload: { kind: "on_camera", presenterChoiceId: null },
        }] },
      });
      const empty = blank("za");
      const undefinedBase = blank("zb");
      const undefinedSlot = undefinedBase.primaryVisualSequence!.slots[0]!;
      if (undefinedSlot.kind !== "content") throw new Error("Missing base slot");
      undefinedSlot.payload = { kind: "undefined", payloadId: randomUUID(), description: "Not chosen" };
      const occupied = blank("zc");
      const occupiedSlot = occupied.primaryVisualSequence!.slots[0]!;
      if (occupiedSlot.kind !== "content") throw new Error("Missing base slot");
      occupiedSlot.payload = {
        kind: "visual", payloadId: randomUUID(), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: "Authored picture" },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
      };
      const outgoing = blank("zd");
      const incoming = blank("ze");
      const opening = blank("zf");
      const chosenPresenter = blank("zg");
      const presenterSlot = chosenPresenter.primaryVisualSequence!.slots[0]!;
      if (presenterSlot.kind !== "content") throw new Error("Missing base slot");
      presenterSlot.payload = { kind: "on_camera", presenterChoiceId: randomUUID() };
      document.activeDraft.blocks.push(empty, undefinedBase, occupied, outgoing, incoming, opening, chosenPresenter);
      document.rowTransitions = [{
        id: randomUUID(), fromRowId: outgoing.id, toRowId: incoming.id,
        effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: "center" }, state: "needs_review",
      }, {
        id: randomUUID(), toRowId: opening.id,
        effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: "right" }, state: "needs_review",
      }];
      await saveDocumentFixture(page, projectId, document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const row = (id: string) => page.locator(`[data-row-id="${id}"]`);
      await row(narrated.id).waitFor();
      expect(await row(narrated.id).locator("[data-wordless-add], [data-wordless-type=wall_of_text]").count()).toBe(0);
      const choices = async (id: string) => {
        const target = row(id);
        await target.getByRole("button", { name: "+ Visual" }).click();
        const menu = target.getByRole("menu", { name: "Add wordless visual" });
        const labels = await menu.getByRole("menuitem").allTextContents();
        await target.getByRole("button", { name: "+ Visual" }).click();
        return labels;
      };
      const ordinaryChoices = ["Onscreen Placeholder", "Need to Find"];
      expect(await choices(empty.id)).toEqual([...ordinaryChoices, "Wall of Text"]);
      expect(await choices(undefinedBase.id)).toEqual([...ordinaryChoices, "Wall of Text"]);
      for (const id of [ordinary.id, occupied.id, incoming.id, outgoing.id, opening.id, chosenPresenter.id]) {
        expect(await choices(id)).toEqual(ordinaryChoices);
      }
      await row(empty.id).getByRole("button", { name: "+ Visual" }).click();
      await row(empty.id).getByRole("menuitem", { name: "Wall of Text" }).click();
      await expect.poll(async () => {
        const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
        const saved = (response.body as SavedDocument).document.activeDraft.blocks.find((item) => item.id === empty.id);
        return saved?.type === "visual_only" ? saved.payload.pictureKind : null;
      }).toBe("wall_of_text");
      await expect.poll(() => row(empty.id).getAttribute("data-row-kind")).toBe("visual_only");
      expect(await row(empty.id).locator("[data-wordless-add]").count()).toBe(0);
      expect(await row(empty.id).locator("[data-visual-hold]").inputValue()).toBe("4.0");

      // Queue a normal picture first while the old blank-row menu is still
      // mounted. The wall choice must recheck eligibility when dequeued.
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let adds = 0;
      await page.route("**/authoring/command", async (route) => {
        const body = route.request().postDataJSON() as { command?: { kind?: string } } | null;
        if (body?.command?.kind === "add_visual_to_wordless_row") {
          adds++;
          if (adds === 1) await held;
        }
        await route.continue();
      });
      try {
        const target = row(undefinedBase.id);
        await target.getByRole("button", { name: "+ Visual" }).click();
        await target.getByRole("menuitem", { name: "Onscreen Placeholder" }).click();
        await expect.poll(() => adds).toBe(1);
        await target.getByRole("menuitem", { name: "Wall of Text" }).click();
        release();
        await expect.poll(() => target.getAttribute("data-row-kind")).toBe("visual_only");
        expect(await target.locator("[data-kind=wall-of-text]").count()).toBe(0);
        expect(adds).toBe(1);
        expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add visual", "Add visual"]);
      } finally { release(); }
    } finally {
      await page.close();
    }
  }, 150_000);

  it("#970 renders saved copy collapsed without media or individual card actions and retains fixed Hold", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Collapsed Wall of Text");
      const { document } = documentFixture(projectId);
      const rowId = randomUUID();
      const payloadId = randomUUID();
      const copy = "  First paragraph <b>literal</b> — 世界\n\nSecond paragraph  ";
      document.activeDraft.blocks.push({
        type: "visual_only", id: rowId, orderKey: "za", version: 1,
        payload: { kind: "visual", payloadId, pictureKind: "wall_of_text",
          source: { kind: "wall_of_text", text: copy }, audioPolicy: "mute" },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      });
      await saveDocumentFixture(page, projectId, document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const row = page.locator(`[data-row-id="${rowId}"]`);
      const card = row.locator(`.visual-card[data-payload-id="${payloadId}"]`);
      await card.waitFor();
      expect(await card.getAttribute("data-kind")).toBe("wall-of-text");
      expect(await card.getAttribute("aria-label")).toBe("Wall of Text");
      const details = card.locator("details[data-wall-copy]");
      const input = details.locator("[data-wall-copy-input]");
      expect(await details.getAttribute("open")).toBeNull();
      expect(await input.isVisible()).toBe(false);
      expect(await card.innerText()).not.toContain("First paragraph");
      expect(await card.locator(".visual-card__image, .visual-card__preview, [data-visual-action-trigger], [data-audio-match], [data-matched-hold], [data-inspect-footage], [data-attach-visual], [data-footage-use], [data-reselect-open]").count()).toBe(0);
      expect(await card.getAttribute("data-visual-drag")).toBeNull();
      expect(await card.getAttribute("data-footage-placement")).toBeNull();
      expect(await card.evaluate((element) => (element as HTMLElement).draggable)).toBe(false);
      expect(await row.locator("[data-wordless-add]").count()).toBe(0);
      await details.locator("summary").click();
      expect(await input.isVisible()).toBe(true);
      expect(await input.inputValue()).toBe(copy);
      expect(await card.locator("b").count()).toBe(0);
      const hold = card.locator("[data-visual-hold]");
      expect(await hold.inputValue()).toBe("4.0");
      await hold.fill("5.5");
      await hold.press("Enter");
      await expect.poll(async () => {
        const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
        const saved = (response.body as SavedDocument).document.activeDraft.blocks.find((item) => item.id === rowId);
        return saved?.type === "visual_only" ? saved.visualOnlyTiming.durationOverrideMs : null;
      }).toBe(5500);
      await page.reload();
      await card.waitFor();
      expect(await details.getAttribute("open")).toBeNull();
      await details.locator("summary").click();
      expect(await input.inputValue()).toBe(copy);
      expect(await hold.inputValue()).toBe("5.5");
    } finally {
      await page.close();
    }
  }, 150_000);

  it("#970 saves exact copy, retains refused drafts and moves the whole row", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      await exposeVisualTestApi(page);
      const projectId = await createProject(page, origin, "Revisioned Wall of Text");
      const { document } = documentFixture(projectId);
      const narrated = document.activeDraft.blocks.find((row) => row.type === "narration")!;
      const ordinary = document.activeDraft.blocks.find((row) => row.type === "visual_only")!;
      const rowId = randomUUID(), payloadId = randomUUID();
      const previous = "Original copy";
      const copy = "  First paragraph <b>literal</b> — 世界\n\nSecond paragraph  ";
      document.activeDraft.blocks.push({
        type: "visual_only", id: rowId, orderKey: "za", version: 1,
        payload: { kind: "visual", payloadId, pictureKind: "wall_of_text",
          source: { kind: "wall_of_text", text: previous }, audioPolicy: "mute" },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 5500 },
      });
      await saveDocumentFixture(page, projectId, document);
      const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      const expected = (text: string) => ({
        id: rowId, type: "visual_only", payload: { payloadId, pictureKind: "wall_of_text",
          source: { kind: "wall_of_text", text } }, visualOnlyTiming: { durationOverrideMs: 5500 },
      });
      const savedRow = async () => (await read()).document.activeDraft.blocks.find((item) => item.id === rowId);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const row = page.locator(`[data-row-id="${rowId}"]`);
      const details = row.locator("[data-wall-copy]");
      const input = details.locator("[data-wall-copy-input]");
      const save = details.getByRole("button", { name: "Save", exact: true });
      await row.waitFor();
      await details.locator("summary").click();
      const before = await read();
      const history = () => page.locator("#undo-history li").allTextContents();
      const initialHistory = await history();
      let writes = 0;
      let moves = 0;
      let deny = true;
      await page.route("**/authoring/command", async (route) => {
        const body = route.request().postDataJSON() as {
          command?: { kind?: string };
          expectedRowEditRevision: number;
          document: ScriptDocumentV2;
        } | null;
        if (["move_wordless_visual", "move_visual_to_row"].includes(body?.command?.kind ?? "")) moves++;
        if (body?.command?.kind !== "set_wall_of_text_copy") return await route.continue();
        writes++;
        expect(body.expectedRowEditRevision).toBe(body.document.rowEditRevision ?? 0);
        if (deny) {
          // Exercise the actual revision check, not a fabricated response.
          return await route.continue({ postData: JSON.stringify({
            ...body, expectedRowEditRevision: body.expectedRowEditRevision + 1,
          }) });
        }
        await route.continue();
      });
      expect(await save.isDisabled()).toBe(true);
      await input.fill(copy);
      await input.fill(previous);
      expect(await save.isDisabled()).toBe(true);
      expect(writes).toBe(0);
      expect(await read()).toEqual(before);
      expect(await history()).toEqual(initialHistory);

      await input.fill(copy);
      await page.evaluate(() => window.__veraVisualTest!.renderEditor());
      expect(await input.isVisible()).toBe(true);
      expect(await input.inputValue()).toBe(copy);
      await save.click();
      await expect.poll(() => writes).toBe(1);
      await expect.poll(() => save.isEnabled()).toBe(true);
      expect(await input.inputValue()).toBe(copy);
      expect(await read()).toEqual(before);
      expect(await history()).toEqual(initialHistory);

      deny = false;
      await save.click();
      await expect.poll(savedRow).toMatchObject(expected(copy));
      await expect.poll(history).toEqual(["Edit Wall of Text copy"]);
      expect((await read()).revision).toBe(before.revision + 1);
      await expect.poll(() => details.getAttribute("open")).toBeNull();
      await details.locator("summary").click();
      await input.press("End");
      await input.pressSequentially("x");
      expect(await input.inputValue()).not.toBe(copy);
      await input.press("Control+z");
      expect(await savedRow()).toMatchObject(expected(copy));
      expect(await history()).toEqual(["Edit Wall of Text copy"]);
      expect(await input.inputValue()).toBe(copy);
      await page.getByRole("button", { name: "Undo Edit Wall of Text copy", exact: true }).click();
      await expect.poll(savedRow).toMatchObject(expected(previous));
      await expect.poll(() => details.getAttribute("open")).toBeNull();
      await details.locator("summary").click();
      await input.fill(copy);
      await save.click();
      await expect.poll(savedRow).toMatchObject(expected(copy));
      await page.reload();
      await row.waitFor();
      expect(await details.getAttribute("open")).toBeNull();
      await details.locator("summary").click();
      expect(await input.inputValue()).toBe(copy);
      expect(await row.locator("[data-visual-hold]").inputValue()).toBe("5.5");
      await details.locator("summary").click();

      const beforeDrop = await read();
      const ordinaryCard = page.locator(`[data-row-id="${ordinary.id}"] [data-visual-drag]`).first();
      await ordinaryCard.dragTo(row.locator(".visuals-cell"));
      expect(await read()).toEqual(beforeDrop);
      expect(moves).toBe(0);
      await row.hover();
      await row.locator("[data-row-action-trigger]").dragTo(page.locator(`[data-row-id="${narrated.id}"]`),
        { targetPosition: { x: 20, y: 2 } });
      await expect.poll(async () => {
        const ids = (await read()).document.activeDraft.blocks.map((item) => item.id);
        return ids.indexOf(rowId) < ids.indexOf(narrated.id);
      }).toBe(true);
      expect(await savedRow()).toMatchObject(expected(copy));
      await row.hover();
      await row.locator("[data-row-action-trigger]").click();
      await row.getByRole("menuitem", { name: "Stash row" }).click();
      await expect.poll(() => row.count()).toBe(0);
      const parked = await read();
      expect(parked.document.stash?.flatMap((bundle) => bundle.rows).find((item) => item.id === rowId))
        .toMatchObject(expected(copy));
      await page.reload();
      await page.locator("#script-rows").waitFor();
      await page.locator("#open-stash").click();
      const entry = page.locator(`[data-stash-row-id="${rowId}"]`);
      await entry.getByRole("button", { name: /^Restore/ }).click();
      const chooser = page.locator("#stash-saved-destination");
      if (await chooser.inputValue() === "") await chooser.selectOption({ index: 1 });
      await page.getByRole("button", { name: "Restore", exact: true }).click();
      await expect.poll(savedRow).toMatchObject(expected(copy));
      expect((await read()).document.stash?.some((bundle) => bundle.rows.some((item) => item.id === rowId))).toBeFalsy();
      await page.reload();
      await row.waitFor();
      await details.locator("summary").click();
      expect(await input.inputValue()).toBe(copy);
      expect(await row.locator("[data-visual-hold]").inputValue()).toBe("5.5");
    } finally {
      await page.close();
    }
  }, 150_000);

  it("#970 rejects a queued copy from an older card baseline without a second command or Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    try {
      await exposeVisualTestApi(page);
      const projectId = await createProject(page, origin, "Stale Wall of Text");
      const { document } = documentFixture(projectId);
      const rowId = randomUUID(), payloadId = randomUUID();
      document.activeDraft.blocks.push({
        type: "visual_only", id: rowId, orderKey: "za", version: 1,
        payload: { kind: "visual", payloadId, pictureKind: "wall_of_text",
          source: { kind: "wall_of_text", text: "Original" }, audioPolicy: "mute" },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      });
      await saveDocumentFixture(page, projectId, document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      const before = await read();
      const details = page.locator(`[data-row-id="${rowId}"] [data-wall-copy]`);
      const input = details.locator("[data-wall-copy-input]");
      const save = details.getByRole("button", { name: "Save", exact: true });
      await details.locator("summary").click();
      await input.fill("Stale unsaved draft");
      let writes = 0;
      await page.route("**/authoring/command", async (route) => {
        const body = route.request().postDataJSON() as { command?: { kind?: string } } | null;
        if (body?.command?.kind === "set_wall_of_text_copy") {
          writes++;
          if (writes === 1) await held;
        }
        await route.continue();
      });
      // Queue a prior edit while the card is still mounted with the old
      // baseline. The stale Save itself must go through the real UI.
      await page.evaluate(({ rowId, payloadId }) => {
        void window.__veraVisualTest!.queueCommand({
          kind: "set_wall_of_text_copy", rowId, payloadId, text: "Newer accepted copy",
        }, "Earlier copy edit", { structural: true });
      }, { rowId, payloadId });
      await expect.poll(() => writes).toBe(1);
      await save.click();
      expect(await save.isDisabled()).toBe(true);
      expect(await input.getAttribute("readonly")).not.toBeNull();
      await page.evaluate(() => window.__veraVisualTest!.renderEditor());
      expect(await input.inputValue()).toBe("Stale unsaved draft");
      expect(await save.isDisabled()).toBe(true);
      release();
      await expect.poll(async () => {
        const current = (await read()).document.activeDraft.blocks.find((item) => item.id === rowId);
        return current?.type === "visual_only" && current.payload.kind === "visual" ? current.payload.source : null;
      }).toMatchObject({ kind: "wall_of_text", text: "Newer accepted copy" });
      await expect.poll(() => details.getAttribute("open")).toBeNull();
      expect(writes).toBe(1);
      expect((await read()).revision).toBe(before.revision + 1);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Earlier copy edit"]);
      await details.locator("summary").click();
      expect(await input.inputValue()).toBe("Newer accepted copy");
      expect(await save.isDisabled()).toBe(true);
    } finally {
      release();
      await page.close();
    }
  }, 150_000);

  it("#621 promotes a blank row, adds two pictures, reorders, edits Hold and moves a wordless picture", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Wordless visual authoring");
    const seeded = documentFixture(projectId);
    const existingWordless = seeded.document.activeDraft.blocks.find((item) => item.type === "visual_only");
    const narrated = seeded.document.activeDraft.blocks.find((item) => item.type === "narration");
    if (!existingWordless || !narrated) throw new Error("missing source rows");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const narratedRow = page.locator(`[data-row-id="${narrated.id}"]`);
    expect(await narratedRow.locator("[data-wordless-add]").count()).toBe(0);
    await page.getByRole("button", { name: "Add row" }).last().click();
    const read = async () => {
      const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
      return (response.body as SavedDocument).document;
    };
    await expect.poll(async () => (await read()).activeDraft.blocks.filter((item) => item.type === "narration").length).toBe(2);
    const blank = (await read()).activeDraft.blocks.find((item) => item.type === "narration" && item.id !== narrated.id);
    if (!blank) throw new Error("Add row did not create a blank narration row");
    const row = page.locator(`[data-row-id="${blank.id}"]`);
    const add = async (type: "Onscreen Placeholder" | "Need to Find") => {
      await row.getByRole("button", { name: "+ Visual" }).click();
      await row.getByRole("menu", { name: "Add wordless visual" }).getByRole("menuitem", { name: type }).click();
    };
    await add("Onscreen Placeholder");
    await expect.poll(() => row.getAttribute("data-row-kind")).toBe("visual_only");
    await add("Onscreen Placeholder");
    const rowModel = async () => (await read()).activeDraft.blocks.find((item) => item.id === blank.id);
    await expect.poll(async () => {
      const current = await rowModel();
      return current?.type === "visual_only" ? 1 + (current.additionalVisuals?.length ?? 0) : 0;
    }).toBe(2);
    let current = await rowModel();
    if (!current || current.type !== "visual_only") throw new Error("blank row did not promote");
    const firstId = current.payload.payloadId;
    const secondId = current.additionalVisuals?.[0]?.payload.payloadId;
    if (!secondId) throw new Error("wordless append missing");
    expect(await row.locator(".visual-card__hold-input").evaluateAll((inputs) =>
      inputs.map((input) => (input as HTMLInputElement).value))).toEqual(["4.0", "4.0"]);
    const secondHold = row.locator(`[data-visual-hold="${secondId}"]`);
    await secondHold.fill("6");
    await secondHold.press("Enter");
    await expect.poll(async () => {
      const model = await rowModel();
      return model?.type === "visual_only" ? model.additionalVisuals?.[0]?.visualOnlyTiming.durationOverrideMs : null;
    }).toBe(6000);
    const undoBeforeBadHold = await page.locator("#undo-history li").allTextContents();
    await row.locator(`[data-visual-hold="${secondId}"]`).fill("-2");
    await row.locator(`[data-visual-hold="${secondId}"]`).press("Enter");
    expect(await row.locator(`[data-visual-hold="${secondId}"]`).inputValue()).toBe("6.0");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(undoBeforeBadHold);
    await row.locator(`[data-visual-hold="${firstId}"]`).fill("5.5");
    await row.locator(`[data-visual-hold="${firstId}"]`).blur();
    await expect.poll(async () => {
      const model = await rowModel();
      return model?.type === "visual_only" ? model.visualOnlyTiming.durationOverrideMs : null;
    }).toBe(5500);
    await page.getByRole("button", { name: "Undo Set visual hold" }).click();
    await expect.poll(async () => {
      const model = await rowModel();
      return model?.type === "visual_only" ? model.visualOnlyTiming.durationOverrideMs : null;
    }).toBe(4000);

    const firstCard = row.locator(`.visual-card[data-payload-id="${firstId}"]`);
    const secondCard = row.locator(`.visual-card[data-payload-id="${secondId}"]`);
    await secondCard.dragTo(firstCard, { sourcePosition: { x: 12, y: 12 }, targetPosition: { x: 20, y: 4 } });
    await expect.poll(async () => {
      const model = await rowModel();
      return model?.type === "visual_only" ? model.payload.payloadId : null;
    }).toBe(secondId);
    expect(await row.locator(".visual-card[data-payload-id]").evaluateAll((cards) =>
      cards.map((item) => (item as HTMLElement).dataset.payloadId))).toEqual([secondId, firstId]);
    expect(await page.locator("#undo-history li").first().textContent()).toBe("Reorder visuals");
    await page.getByRole("button", { name: "Undo Reorder visuals" }).click();
    await expect.poll(async () => {
      const model = await rowModel();
      return model?.type === "visual_only" ? model.payload.payloadId : null;
    }).toBe(firstId);
    await secondCard.dragTo(firstCard, { sourcePosition: { x: 12, y: 12 }, targetPosition: { x: 20, y: 4 } });
    await expect.poll(async () => {
      const model = await rowModel();
      return model?.type === "visual_only" ? model.payload.payloadId : null;
    }).toBe(secondId);

    const destination = page.locator(`[data-row-id="${existingWordless.id}"]`);
    await row.locator(`.visual-card[data-payload-id="${firstId}"]`).dragTo(destination.locator(".visuals-cell"), {
      sourcePosition: { x: 12, y: 12 },
      targetPosition: { x: 100, y: 45 },
    });
    await expect.poll(async () => {
      const model = (await read()).activeDraft.blocks.find((item) => item.id === existingWordless.id);
      return model?.type === "visual_only" ? model.additionalVisuals?.at(-1)?.payload.payloadId : null;
    }).toBe(firstId);
    current = await rowModel();
    expect(current?.type === "visual_only" ? current.payload.payloadId : null).toBe(secondId);
    expect(await destination.getByRole("button", { name: "Attach to words" }).count()).toBe(0);
    await page.reload();
    await expect.poll(() => row.locator(".visual-card[data-payload-id]").count()).toBe(1);
    expect(await row.locator(`[data-visual-hold="${secondId}"]`).inputValue()).toBe("6.0");
    expect(await destination.locator(`.visual-card[data-payload-id="${firstId}"]`).count()).toBe(1);
    const destinationModel = (await read()).activeDraft.blocks.find((item) => item.id === existingWordless.id);
    expect(destinationModel?.type === "visual_only" ? destinationModel.additionalVisuals?.at(-1)?.visualOnlyTiming.durationOverrideMs : null)
      .toBe(4000);
    await page.close();
  }, 150_000);

  it("drags a trimmed picture into another narrated row, attaches across two cues, undoes and reloads", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Move trimmed visual and Attach");
    const seeded = draggableVisualFixture(projectId);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const source = page.locator(`[data-row-id="${seeded.sourceId}"]`);
    const target = page.locator(`[data-row-id="${seeded.targetId}"]`);
    const originalOrder = seeded.rowIds;
    const saved = async () => {
      const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
      return (response.body as SavedDocument).document;
    };
    const waiting = async () => {
      const row = (await saved()).activeDraft.blocks.find((item) => item.id === seeded.targetId);
      return row?.type === "narration" ? row.unattachedVisuals?.find((item) => item.slotId === seeded.movedSlotId) : undefined;
    };
    await source.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"]`).dragTo(target.locator(".visuals-cell"), {
      targetPosition: { x: 110, y: 45 },
    });
    await expect.poll(async () => waiting()).toMatchObject({ payload: seeded.movedPayload });
    expect((await saved()).activeDraft.blocks.filter((item) => item.type === "narration").map((item) => item.id))
      .toEqual(originalOrder);
    await expect.poll(() => target.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"] [data-attach-visual]`).isVisible()).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Move visual"]);

    await target.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"] [data-attach-visual]`).click();
    await selectText(target.locator("[data-narration-editor]"), seeded.targetTokenRange.start, seeded.targetTokenRange.end);
    await expect.poll(() => target.getByRole("button", { name: "Attach visual", exact: true }).isVisible()).toBe(true);
    await target.getByRole("button", { name: "Attach visual", exact: true }).click();
    await expect.poll(async () => waiting()).toBeUndefined();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.targetId))
      ?.primaryVisualSequence?.slots.some((item) => item.kind === "content" && item.id === seeded.movedSlotId)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Attach visual", "Move visual"]);
    const projected = await appRequest(page, "/authoring/projection", "POST", { document: await saved() });
    const cards = (projected.body as { projection: { rows: Array<{ blockId: string; cards: Array<{
      slotId: string; startTokenIndex: number; endTokenIndexExclusive: number; compact: boolean;
    }> }> } }).projection.rows.find((item) => item.blockId === seeded.targetId)?.cards ?? [];
    expect(cards.some((item) => item.slotId === seeded.movedSlotId && item.startTokenIndex === 3 &&
      item.endTokenIndexExclusive === 7 && !item.compact)).toBe(true);

    await page.getByRole("button", { name: "Undo Attach visual" }).click();
    await expect.poll(async () => waiting()).toMatchObject({ payload: seeded.movedPayload });
    await page.getByRole("button", { name: "Undo Move visual" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.sourceId))
      ?.primaryVisualSequence?.slots.some((item) => item.kind === "content" && item.id === seeded.movedSlotId))
      .toBe(true);
    await source.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"]`).dragTo(target.locator(".visuals-cell"), {
      targetPosition: { x: 110, y: 45 },
    });
    await expect.poll(async () => waiting()).toMatchObject({ payload: seeded.movedPayload });
    await page.reload();
    await expect.poll(() => target.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"] [data-attach-visual]`).isVisible()).toBe(true);
    expect(await waiting()).toMatchObject({ payload: seeded.movedPayload });
    await page.close();
  }, 90_000);

  it("cancels a waiting visual's Attach with Escape without changing rows or Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Cancel Attach visual");
    const seeded = draggableVisualFixture(projectId);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const target = page.locator(`[data-row-id="${seeded.targetId}"]`);
    const source = page.locator(`[data-row-id="${seeded.sourceId}"]`);
    await source.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"]`).dragTo(target.locator(".visuals-cell"), {
      targetPosition: { x: 110, y: 45 },
    });
    await expect.poll(() => target.locator(`[data-slot-id="${seeded.movedSlotId}"] [data-attach-visual]`).isVisible()).toBe(true);
    // Start a second *native* card drag, then Escape before dropping. A
    // canceled card move must not accidentally become a row handle move.
    const waitingCard = target.locator(`.visual-card[data-slot-id="${seeded.movedSlotId}"]`);
    const dragBox = await waitingCard.boundingBox();
    const dropBox = await source.locator(".visuals-cell").boundingBox();
    if (!dragBox || !dropBox) throw new Error("missing native picture drag surfaces");
    await page.evaluate(() => {
      document.querySelector("#script-rows")?.addEventListener("dragstart", (event) => {
        if ((event.target as Element)?.closest("[data-visual-drag]")) document.body.dataset.cardDragStarted = "true";
      }, { once: true });
    });
    await page.mouse.move(dragBox.x + 18, dragBox.y + 17);
    await page.mouse.down();
    await page.mouse.move(dragBox.x + 58, dragBox.y + 35, { steps: 8 });
    await expect.poll(() => page.locator("body").getAttribute("data-card-drag-started")).toBe("true");
    await page.keyboard.press("Escape");
    await page.mouse.move(dropBox.x + 50, dropBox.y + 45, { steps: 8 });
    await page.mouse.up();
    expect((await narrationRowFromApi(page, projectId, seeded.sourceId))?.unattachedVisuals).toBeUndefined();
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Move visual"]);
    await target.locator(`[data-slot-id="${seeded.movedSlotId}"] [data-attach-visual]`).click();
    const editor = target.locator("[data-narration-editor]");
    await selectText(editor, seeded.targetTokenRange.start, seeded.targetTokenRange.end);
    await expect.poll(() => target.getByRole("button", { name: "Attach visual", exact: true }).isVisible()).toBe(true);
    await editor.press("Escape");
    await expect.poll(() => target.getByRole("button", { name: "Attach visual", exact: true }).isVisible()).toBe(false);
    await expect.poll(() => target.locator(`[data-slot-id="${seeded.movedSlotId}"] [data-attach-visual]`).isVisible()).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Move visual"]);
    expect((await narrationRowFromApi(page, projectId, seeded.targetId))?.unattachedVisuals)
      .toMatchObject([{ slotId: seeded.movedSlotId, payload: seeded.movedPayload }]);
    await page.close();
  }, 90_000);

  it("adds, renames and deletes a section break with inline cancel/no-op and exact Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Section command controls");
    const seeded = multiNarrationDocumentFixture(projectId, ["Opening\nparagraph", "Middle scene", "Closing scene"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const divider = page.locator(`[data-after-row-id="${seeded.rowIds[0]}"][data-before-row-id="${seeded.rowIds[1]}"]`);
    const addSection = async () => {
      await divider.locator("[data-row-add-options]").click();
      await divider.getByRole("menuitem", { name: "Add section" }).click();
    };
    expect(await page.locator("[data-section-add]").count()).toBe(3);
    expect(await page.locator("[data-section-add]").first().getAttribute("aria-label")).toBe("Add section");
    await divider.locator("[data-row-add-options]").click();
    await divider.getByRole("menuitem", { name: "Add section" }).press("Escape");
    expect(await divider.getByRole("menuitem", { name: "Add section" }).isVisible()).toBe(false);
    await addSection();
    await page.getByRole("textbox", { name: "New section title" }).press("Escape");
    expect(await page.locator(".script-section-heading").count()).toBe(0);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);

    await addSection();
    await page.getByRole("textbox", { name: "New section title" }).press("Enter");
    expect(await page.locator(".script-section-heading").count()).toBe(0);
    expect(await page.locator("[data-section-title-form]").count()).toBe(0);

    await addSection();
    const newTitle = page.getByRole("textbox", { name: "New section title" });
    await newTitle.fill("  Act I  ");
    await newTitle.press("Enter");
    await expect.poll(async () => await page.locator(".script-section-heading__title").allTextContents()).toEqual(["Act I"]);
    expect(await page.locator("[data-section-add]").count()).toBe(2);
    const actions = page.getByRole("button", { name: /Section actions for/u });
    await actions.click();
    await page.getByRole("menuitem", { name: "Rename section" }).click();
    const rename = page.getByRole("textbox", { name: "Rename section title" });
    await rename.fill("Discarded");
    await rename.press("Escape");
    expect(await page.locator(".script-section-heading__title").allTextContents()).toEqual(["Act I"]);

    await actions.click();
    await page.getByRole("menuitem", { name: "Rename section" }).click();
    await rename.press("Enter"); // unchanged title is not a model command
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add section"]);
    await actions.click();
    await page.getByRole("menuitem", { name: "Rename section" }).click();
    await rename.fill("  Act II ");
    await rename.press("Enter");
    await expect.poll(async () => await page.locator(".script-section-heading__title").allTextContents()).toEqual(["Act II"]);
    await actions.click();
    await page.getByRole("menuitem", { name: "Delete section break" }).click();
    await expect.poll(async () => page.locator(".script-section-heading").count()).toBe(0);
    expect(await page.locator(".script-row").count()).toBe(4); // three narration rows + seeded visual-only row
    expect(await page.locator("#undo-history li").allTextContents()).toEqual([
      "Delete section break", "Rename section", "Add section",
    ]);

    await page.getByRole("button", { name: "Undo Delete section break" }).click();
    await expect.poll(async () => page.locator(".script-section-heading__title").allTextContents()).toEqual(["Act II"]);
    await page.getByRole("button", { name: "Undo Rename section" }).click();
    await expect.poll(async () => page.locator(".script-section-heading__title").allTextContents()).toEqual(["Act I"]);
    await expect.poll(async () => page.locator("#save-status").textContent()).toBe("Saved");
    const saved = await appRequest(page, `/authoring/projects/${projectId}/document`);
    const savedBlocks = (saved.body as SavedDocument).document.activeDraft.blocks;
    const heading = savedBlocks.find((block) => block.type === "section");
    expect(heading?.type === "section" ? heading.title : null).toBe("Act I");
    const firstNarration = savedBlocks.find((block) => block.id === seeded.rowIds[0]);
    expect(firstNarration?.type === "narration" ? firstNarration.text : null)
      .toBe("Opening\nparagraph");

    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await page.locator(".script-section-heading__title").allTextContents()).toEqual(["Act I"]);
    const outputFile = `sections-${randomUUID()}.json`;
    await execFile("npm", ["--prefix", REPOSITORY_ROOT, "run", "export:script", "--", projectId, outputFile], {
      cwd: directory,
      env: { ...process.env, VERA_STT_QA_PORT: String(config.port), VERA_STT_QA_AUTHORING_TOKEN: authoringToken },
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const exported = JSON.parse(await readFile(join(directory, outputFile), "utf8")) as ScriptDocumentV2;
    expect(exported.activeDraft.blocks).toEqual(savedBlocks);
    await page.close();
  }, 90_000);

  it("keeps an opening section's Delete break absent", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Opening section");
    const seeded = multiNarrationDocumentFixture(projectId, ["First", "Second"]);
    seeded.document.activeDraft.blocks.unshift({ type: "section", id: randomUUID(), title: "Opening", orderKey: "opening", version: 1 });
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator(".script-section-heading").waitFor();
    await page.getByRole("button", { name: /Section actions for/u }).click();
    expect(await page.locator("[data-section-delete]").count()).toBe(0);
    await page.close();
  }, 90_000);

  it("coalesces adjacent typing and backspace but separates pauses and cursor movements", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Useful typing history");
    const seeded = editableDocumentFixture(projectId, "sun");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, 3);
    await page.keyboard.type(" moon", { delay: 0 });
    await waitForNarrationText(page, projectId, seeded.rowId, "sun moon");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Edit narration"]);
    await page.waitForTimeout(1150);
    await page.keyboard.type("lit", { delay: 0 });
    await waitForNarrationText(page, projectId, seeded.rowId, "sun moonlit");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Edit narration", "Edit narration"]);

    await editor.press("ArrowLeft");
    await editor.press("ArrowRight"); // return to same caret, but start a separate history step
    await page.keyboard.type("!", { delay: 0 });
    await waitForNarrationText(page, projectId, seeded.rowId, "sun moonlit!");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual([
      "Edit narration", "Edit narration", "Edit narration",
    ]);
    await page.getByRole("button", { name: "Undo Edit narration" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "sun moonlit");
    await page.getByRole("button", { name: "Undo Edit narration" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "sun moon");
    await page.getByRole("button", { name: "Undo Edit narration" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "sun");

    await placeCaret(editor, 3);
    await editor.press("Backspace");
    await editor.press("Backspace");
    await waitForNarrationText(page, projectId, seeded.rowId, "s");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Edit narration"]);
    await page.getByRole("button", { name: "Undo Edit narration" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "sun");
    await page.close();
  }, 90_000);

  it("does not remount focused typing after asynchronous visual projections", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Typing projection must preserve Undo grouping");
    const seeded = editableDocumentFixture(projectId, "sun");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, 3);
    await editor.evaluate((node) => { node.setAttribute("data-typing-mount", "original"); });
    // Each key is slower than the projection debounce, but still in the same
    // author's typing group. A forced projection rerender used to split Undo.
    await page.keyboard.type("light", { delay: 160 });
    await waitForNarrationText(page, projectId, seeded.rowId, "sunlight");
    await page.waitForTimeout(200);
    expect(await editor.getAttribute("data-typing-mount")).toBe("original");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Edit narration"]);
    await page.getByRole("button", { name: "Undo Edit narration" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "sun");
    await page.close();
  }, 90_000);

  it.each([1024, 1280])("keeps the header and native authoring slider stationary at %i px", async (width) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 768 });
    const projectId = await createProject(page, origin, `Stationary slider ${width}`);
    const seeded = editableDocumentFixture(projectId, "Long narration ".repeat(380));
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const slider = page.locator("#authoring-size");
    await setSlider(page, "#authoring-size", 100);
    const before = await slider.boundingBox();
    const barBefore = await page.locator(".app-bar").boundingBox();
    if (!before || !barBefore) throw new Error("Slider/header absent");
    const centerY = before.y + before.height / 2;
    await page.mouse.move(before.x + 2, centerY);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width - 2, centerY, { steps: 12 });
    await page.mouse.up();
    expect(Number(await slider.inputValue())).toBeGreaterThanOrEqual(145);
    for (const percent of [80, 100, 150]) {
      await setSlider(page, "#authoring-size", percent);
      const after = await slider.boundingBox();
      const header = await page.locator(".app-bar").boundingBox();
      if (!after || !header) throw new Error("Slider/header disappeared while dragging");
      expect(Math.abs(after.x - before.x)).toBeLessThan(1);
      expect(Math.abs(after.y - before.y)).toBeLessThan(1);
      expect(Math.abs(after.width - before.width)).toBeLessThan(1);
      expect(Math.abs(header.height - barBefore.height)).toBeLessThan(1);
      expect(await page.locator(".script-paper").evaluate((el) => getComputedStyle(el).zoom)).toBe(String(percent / 100));
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(async () => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const scrolledBar = await page.locator(".app-bar").boundingBox();
    expect(Math.abs((scrolledBar?.y ?? -100) - barBefore.y)).toBeLessThan(1);
    // Context pages share localStorage; leave the original view default for
    // the existing persistence test's fresh-project expectation.
    await setSlider(page, "#authoring-size", 100);
    await page.close();
  }, 90_000);

  it.each([
    ["a\nb\n\nc", ["front a\nb", "cback"]],
    ["a\r\nb\r\n\r\nc", ["front a\nb", "cback"]],
    ["a\n\nb\n", ["front a", "b\nback"]],
    ["a\n\nb\n\nc", ["front a", "b", "cback"]],
  ])("pastes plain %j into the middle as a single Undo step", async (clipboard, expected) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Plain clipboard rows");
    const seeded = editableDocumentFixture(projectId, "front back");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, "front ".length);
    await dispatchPlainPaste(editor, clipboard);
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(expected);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Paste text"]);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(["front back"]);
    await page.close();
  }, 90_000);

  it("keeps a single LF and terminal LF inside one row, with no HTML pasted", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Clipboard paragraph");
    const seeded = editableDocumentFixture(projectId, "hello world");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, "hello world".length);
    await dispatchPlainPaste(editor, "\r\nnext\r\n");
    await waitForNarrationText(page, projectId, seeded.rowId, "hello world\nnext\n");
    expect((await narrationRowsFromApi(page, projectId)).length).toBe(1);
    expect(await editorText(editor)).toBe("hello world\nnext\n");
    await page.close();
  }, 90_000);

  it("keeps the original suffix word IDs and anchored visuals on the pasted row", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Paste visual anchor");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta echo foxtrot", true);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, "alpha beta gamma delta ".length);
    await dispatchPlainPaste(editor, "a\nb\n\nc ");
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "alpha beta gamma delta a\nb", "c echo foxtrot",
    ]);
    const rows = await narrationRowsFromApi(page, projectId);
    expect(rows[1]?.tokens.find((token) => token.value === "echo")?.id).toBe(seeded.anchorTokenId);
    expect(JSON.stringify(rows[1]?.primaryVisualSequence)).toContain(seeded.anchorTokenId);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "alpha beta gamma delta echo foxtrot");
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual((seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId) as
        Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }>).primaryVisualSequence);
    await page.close();
  }, 90_000);

  it("does not merge a preceding edit's Undo with a paste, including selection replacement and Unicode", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Prior edit and paste");
    const seeded = editableDocumentFixture(projectId, "one two three");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.fill("one two three edited");
    await waitForNarrationText(page, projectId, seeded.rowId, "one two three edited");
    await selectText(editor, "one ".length, "one two".length);
    await dispatchPlainPaste(editor, "😀\n\nnext");
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "one 😀", "next three edited",
    ]);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Paste text", "Edit narration"]);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "one two three edited");
    await page.getByRole("button", { name: "Undo Edit narration" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "one two three");
    await page.close();
  }, 90_000);

  it("pastes after an emoji without splitting its UTF-16 surrogate pair", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "UTF-16 clipboard boundary");
    const seeded = editableDocumentFixture(projectId, "hello 😀 world");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, "hello 😀".length);
    await dispatchPlainPaste(editor, " waves\n\nthen");
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "hello 😀 waves", "then world",
    ]);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Paste text"]);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "hello 😀 world");
    await page.close();
  }, 90_000);

  it("uses exact row gaps for leading and trailing blank clipboard blocks", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Paste blank blocks");
    const seeded = editableDocumentFixture(projectId, "start end");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, 0);
    await dispatchPlainPaste(editor, "\n\nnew ");
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "", "new start end",
    ]);
    await expect.poll(async () => await page.locator(".script-row").count()).toBeGreaterThanOrEqual(3);
    await page.close();
  }, 90_000);

  it("creates an empty row for a trailing blank line at the end of the script", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Trailing blank clipboard block");
    const seeded = editableDocumentFixture(projectId, "first row");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, "first row".length);
    await dispatchPlainPaste(editor, "\n\n");
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "first row", "",
    ]);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(["first row"]);
    await page.close();
  }, 90_000);

  it("inserts all pasted rows inside their existing section without moving the next heading", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Clipboard within section");
    const seeded = multiNarrationDocumentFixture(projectId, ["before section", "after section"]);
    const sectionId = randomUUID();
    seeded.document.activeDraft.blocks.splice(1, 0, {
      type: "section", id: sectionId, orderKey: `section-${sectionId}`, title: "Section two", version: 1,
    });
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowIds[0]}"] [data-narration-editor]`);
    await placeCaret(editor, "before section".length);
    await dispatchPlainPaste(editor, " first\n\nsecond");
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "before section first", "second", "after section",
    ]);
    const saved = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    expect(saved.document.activeDraft.blocks.slice(0, 4).map((block) => block.type)).toEqual([
      "narration", "narration", "section", "narration",
    ]);
    expect(saved.document.activeDraft.blocks[2]?.id).toBe(sectionId);
    expect(saved.document.activeDraft.blocks[3]?.id).toBe(seeded.rowIds[1]);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "before section", "after section",
    ]);
    await page.close();
  }, 90_000);

  it("serializes a paste behind a pending text edit without reading invented word IDs", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Queued typing before paste");
    const seeded = editableDocumentFixture(projectId, "first second");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    let requests = 0;
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void;
    const firstReleased = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      requests += 1;
      if (requests === 1) { started(); await firstReleased; }
      await route.continue();
    });
    await editor.fill("first second typed");
    await firstStarted;
    await placeCaret(editor, "first ".length);
    await dispatchPlainPaste(editor, "a\n\nb");
    await page.waitForTimeout(40);
    expect(requests).toBe(1);
    release();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      "first a", "bsecond typed",
    ]);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Paste text", "Edit narration"]);
    await page.getByRole("button", { name: "Undo Paste text" }).click();
    await waitForNarrationText(page, projectId, seeded.rowId, "first second typed");
    await page.close();
  }, 90_000);

  it("rolls back a refused later paste substep, preserving the visible draft without save or Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Refused paste rollback");
    const seeded = editableDocumentFixture(projectId, "start finish");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    let requests = 0;
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      requests += 1;
      if (requests === 2) {
        await route.fulfill({ status: 200, contentType: "application/json",
          body: JSON.stringify({ ok: false, diagnostics: [{ message: "Deliberate second-step refusal" }] }) });
        return;
      }
      await route.continue();
    });
    await placeCaret(editor, "start ".length);
    await dispatchPlainPaste(editor, "a\n\nb");
    await expect.poll(async () => await page.locator("#save-status").textContent())
      .toContain("Deliberate second-step refusal");
    expect(requests).toBe(2);
    expect(await editorText(editor)).toBe("start a\n\nbfinish");
    expect((await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(["start finish"]);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    await page.locator("#discard-edit").waitFor({ state: "visible" });
    page.once("dialog", async (dialog) => await dialog.accept());
    await page.locator("#discard-edit").click();
    expect(await editorText(editor)).toBe("start finish");
    await page.close();
  }, 90_000);

  it("#786 keeps words typed after a refused edit or paste in the unsaved text until it is discarded", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Typing after a refusal");
    const seeded = editableDocumentFixture(projectId, "start finish");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.waitFor({ state: "visible" });
    let requests = 0;
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      requests += 1;
      await route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ ok: false, diagnostics: [{ message: "Deliberate refusal" }] }) });
    });
    const refusals = [
      { edit: () => page.keyboard.type("x"), kept: "start xfinish" },
      { edit: () => dispatchPlainPaste(editor, "a\n\nb"), kept: "start a\n\nbfinish" },
    ];
    for (const [index, { edit, kept }] of refusals.entries()) {
      await placeCaret(editor, "start ".length);
      await edit();
      // The refusal arrives before the next key, as it does on a busy machine.
      await page.locator("#discard-edit").waitFor({ state: "visible" });
      await expect.poll(() => page.locator("#discard-edit").isEnabled()).toBe(true);
      expect(await editorText(editor)).toBe(kept);
      await page.keyboard.type(" and more ");
      expect(await editorText(editor)).toBe(kept.replace("finish", " and more finish"));
      expect(requests).toBe(index + 1);
      page.once("dialog", async (dialog) => await dialog.accept());
      await page.locator("#discard-edit").click();
      expect(await editorText(editor)).toBe("start finish");
    }
    expect((await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(["start finish"]);
    await page.close();
  }, 90_000);

  it("uses Return for saved paragraph breaks and paragraph Backspace without creating rows", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Paragraph keyboard project");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, 6);
    await editor.press("Enter");
    await waitForNarrationText(page, projectId, seeded.rowId, "alpha \nbeta gamma");
    expect(await narrationRowsFromApi(page, projectId)).toHaveLength(1);
    await placeCaret(editor, 7);
    await editor.press("Backspace");
    await waitForNarrationText(page, projectId, seeded.rowId, "alpha beta gamma");
    await placeCaret(editor, "alpha beta gamma".length);
    await editor.press("Enter");
    await waitForNarrationText(page, projectId, seeded.rowId, "alpha beta gamma\n");
    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await editorText(editor)).toBe("alpha beta gamma\n");
    await page.close();
  }, 90_000);

  it("breaks before an intact word on mid-word Return and preserves its IDs (#977)", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Mid-word paragraph project");
    const text = "alpha beta gamma";
    const broken = "alpha \nbeta gamma";
    const seeded = editableDocumentFixture(projectId, text);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    const initial = seeded.document.activeDraft.blocks.find((row) => row.id === seeded.rowId);
    if (initial?.type !== "narration") throw new Error("missing narration fixture");
    const words = initial.tokens.map(({ id, value }) => ({ id, value }));
    const checkBreak = async () => {
      await waitForNarrationText(page, projectId, seeded.rowId, broken);
      const rows = await narrationRowsFromApi(page, projectId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tokens.map(({ id, value }) => ({ id, value }))).toEqual(words);
      await expect.poll(() => editorText(editor)).toBe(broken);
    };
    try {
      await placeCaret(editor, 8);
      await editor.press("Enter");
      await checkBreak();
      await expect.poll(() => page.locator("#undo-history li").allTextContents()).toEqual(["New paragraph"]);
      await page.getByRole("button", { name: "Undo New paragraph" }).click();
      await waitForNarrationText(page, projectId, seeded.rowId, text);
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.tokens).toEqual(initial.tokens);
      await expect.poll(() => editorText(editor)).toBe(text);

      await placeCaret(editor, 2);
      await editor.press("Enter");
      expect(await editorText(editor)).toBe(text);
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(text);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);

      await placeCaret(editor, 8);
      await editor.evaluate((element) => element.dispatchEvent(new InputEvent("beforeinput", {
        inputType: "insertParagraph", bubbles: true, cancelable: true,
      })));
      await checkBreak();
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
      await page.reload();
      await page.locator("#script-rows").waitFor({ state: "visible" });
      await checkBreak();
    } finally { await page.close(); }
  }, 90_000);

  it("Tab splits and focuses the new row; immediate Backspace restores exact clipped visuals", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "D124 keyboard project");
    const text = "the harbor sleeps the harbor wakes";
    const seeded = editableDocumentFixture(projectId, text, true);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await placeCaret(editor, 18);
    await editor.press("Tab");
    await waitForNarrationCount(page, projectId, 2);
    const splitRows = await narrationRowsFromApi(page, projectId);
    expect(splitRows.map((row) => row.text)).toEqual(["the harbor sleeps", "the harbor wakes"]);
    const newRowId = splitRows[1]!.id;
    await expect.poll(async () => await page.evaluate(() =>
      document.activeElement?.closest("[data-row-id]")?.getAttribute("data-row-id"))).toBe(newRowId);
    await page.locator(`[data-row-id="${newRowId}"] [data-narration-editor]`).press("Backspace");
    await waitForNarrationCount(page, projectId, 1);
    const restored = await narrationRowFromApi(page, projectId, seeded.rowId);
    const initial = seeded.document.activeDraft.blocks.find((row) => row.id === seeded.rowId);
    expect(restored?.text).toBe(text);
    expect(restored?.tokens).toEqual(initial?.type === "narration" ? initial.tokens : []);
    expect(restored?.primaryVisualSequence).toEqual(initial?.type === "narration" ? initial.primaryVisualSequence : null);
    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.click();
    await waitForNarrationCount(page, projectId, 2);
    await undo.click();
    await waitForNarrationCount(page, projectId, 1);
    await page.close();
  }, 90_000);

  it.each([
    { keys: ["Backspace"], expected: ["alpha beta gamma"], undoLabel: "Join rows", requests: 2 },
    { keys: ["x"], expected: ["alpha", "xbeta gamma"], undoLabel: "Edit narration", requests: 2 },
    { keys: ["x", "Enter"], expected: ["alpha", "xbeta gamma"], undoLabel: "Edit narration", requests: 2 },
    { keys: ["x", "y"], expected: ["alpha", "xybeta gamma"], undoLabel: "Edit narration", requests: 3 },
    { keys: ["x", "Control+z"], expected: ["alpha", "beta gamma"], undoLabel: "Split row", requests: 2 },
    { keys: ["paste"], expected: ["alpha", "pasted beta gamma"], undoLabel: "Paste text", requests: 2 },
  ])("hands $keys to the new row while the Tab split command is held (#716)", async ({ keys, expected, undoLabel, requests }) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, `Pending split ${keys.join(" ")}`);
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    let started!: () => void;
    let release!: () => void;
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    const firstReleased = new Promise<void>((resolve) => { release = resolve; });
    let commands = 0;
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      if (++commands === 1) { started(); await firstReleased; }
      await route.continue();
    });
    try {
      await placeCaret(editor, 6);
      await page.keyboard.press("Tab");
      await firstStarted;
      for (const key of keys) {
        if (key === "paste") {
          await editor.evaluate((element) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain", "pasted ");
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
          });
        } else await page.keyboard.press(key);
      }
      expect(commands).toBe(1);
    } finally { release(); }
    try {
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
      expect(commands).toBe(requests);
      const rows = await narrationRowsFromApi(page, projectId);
      expect(rows.map((row) => row.text)).toEqual(expected);
      expect(await page.locator("#discard-edit").isHidden()).toBe(true);
      await expect.poll(() => page.locator("[data-narration-editor]").allTextContents()).toEqual(expected);
      if (undoLabel !== "Split row") {
        await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-row-id]")?.getAttribute("data-row-id")))
          .toBe(rows.at(-1)?.id);
        await page.getByRole("button", { name: `Undo ${undoLabel}` }).click();
        await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
          .toEqual(["alpha", "beta gamma"]);
      }
      await page.getByRole("button", { name: "Undo Split row" }).click();
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
        .toEqual(["alpha beta gamma"]);
    } finally { await page.close(); }
  }, 90_000);

  it("keeps queued text copyable when the held Tab split is refused (#716)", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Refused pending split");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    let started!: () => void;
    let release!: () => void;
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    const firstReleased = new Promise<void>((resolve) => { release = resolve; });
    let commands = 0;
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      if (++commands !== 1) return await route.continue();
      started(); await firstReleased;
      await route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ ok: false, diagnostics: [{ message: "Deliberate split refusal" }] }) });
    });
    try {
      await placeCaret(editor, 6);
      await page.keyboard.press("Tab");
      await firstStarted;
      await page.keyboard.press("x");
      await page.keyboard.press("y");
    } finally { release(); }
    try {
      const discard = page.getByRole("button", { name: "Discard unsaved text" });
      await discard.waitFor({ state: "visible" });
      await expect.poll(() => discard.isEnabled()).toBe(true);
      expect(await page.locator("#save-status").textContent()).toContain("Deliberate split refusal");
      expect(await editorText(editor)).toBe("alpha xybeta gamma");
      expect(commands).toBe(1);
      expect((await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(["alpha beta gamma"]);
      page.once("dialog", async (dialog) => await dialog.accept());
      await discard.click();
      await expect.poll(() => editorText(editor)).toBe("alpha beta gamma");
      await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
    } finally { await page.close(); }
  }, 90_000);

  it("Tab at the end makes a valid blank row, and Backspace cannot join across a section", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Tab and section project");
    const seeded = multiNarrationDocumentFixture(projectId, ["first line", "second line"]);
    const sectionId = randomUUID();
    seeded.document.activeDraft.blocks.splice(1, 0, {
      type: "section", id: sectionId, orderKey: `section-${sectionId}`, title: "Second act", version: 1,
    });
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const first = page.locator(`[data-row-id="${seeded.rowIds[0]}"] [data-narration-editor]`);
    await placeCaret(first, "first line".length);
    await first.press("Tab");
    await waitForNarrationCount(page, projectId, 3);
    const rows = await narrationRowsFromApi(page, projectId);
    const blank = rows[1];
    expect(blank?.text).toBe("");
    expect(blank?.primaryVisualSequence?.slots[0]?.kind).toBe("content");
    await expect.poll(async () => await page.evaluate(() =>
      document.activeElement?.closest("[data-row-id]")?.getAttribute("data-row-id"))).toBe(blank?.id);
    await page.getByRole("button", { name: /^Undo\b/u }).click();
    await waitForNarrationCount(page, projectId, 2);
    const second = page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    await placeCaret(second, 0);
    await second.press("Backspace");
    await expect.poll(async () => await page.locator("#save-status").textContent())
      .toContain("Rows cannot be joined across a section break");
    expect((await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(["first line", "second line"]);
    await page.close();
  }, 90_000);

  it("requires an authentic immediately current server split proof for D124 replay", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "D124 server proof project");
    const seeded = editableDocumentFixture(projectId, "the harbor sleeps the harbor wakes", true);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const document = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const row = document.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (!row || row.type !== "narration") throw new Error("missing D124 source row");
    const newRowId = randomUUID();
    const splitCommand = { kind: "split_row", rowId: row.id, newRowId, at: { beforeTokenId: row.tokens[3]!.id } };
    const split = (await appRequest(page, "/authoring/command", "POST", { document: document.document, command: splitCommand })).body as {
      ok: boolean; document: ScriptDocumentV2; splitProof: string;
    };
    expect(split.ok).toBe(true);
    expect(split.splitProof).toMatch(/^[0-9a-f]{64}$/u);
    const join = { kind: "join_rows", rowId: newRowId, direction: "previous", words: null };
    const forged = (await appRequest(page, "/authoring/command", "POST", {
      document: split.document, command: join, splitProof: "f".repeat(64),
    })).body as { ok: boolean; diagnostics: Array<{ code: string }> };
    expect(forged.ok).toBe(false);
    expect(forged.diagnostics[0]?.code).toBe("ROW_SPLIT_CONTEXT_STALE");
    const tampered = structuredClone(split.document);
    const tamperedRow = tampered.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (!tamperedRow || tamperedRow.type !== "narration") throw new Error("missing split replay source row");
    tamperedRow.text += " forged";
    const changedDocument = (await appRequest(page, "/authoring/command", "POST", {
      document: tampered, command: join, splitProof: split.splitProof,
    })).body as { ok: boolean; diagnostics: Array<{ code: string }> };
    expect(changedDocument.ok).toBe(false);
    expect(changedDocument.diagnostics[0]?.code).toBe("ROW_SPLIT_CONTEXT_STALE");
    const changedRevisionDocument = structuredClone(split.document);
    changedRevisionDocument.rowEditRevision = (changedRevisionDocument.rowEditRevision ?? 0) + 1;
    const changedRevision = (await appRequest(page, "/authoring/command", "POST", {
      document: changedRevisionDocument, command: join, splitProof: split.splitProof,
    })).body as { ok: boolean; diagnostics: Array<{ code: string }> };
    expect(changedRevision.ok).toBe(false);
    expect(changedRevision.diagnostics[0]?.code).toBe("ROW_SPLIT_CONTEXT_STALE");
    // Read-only visual range preflight must leave the server's immediate
    // D124 split proof intact so Cancel cannot make a later exact join stale.
    const splitRow = split.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (splitRow?.type !== "narration" || !splitRow.primaryVisualSequence) throw new Error("missing split visual row");
    const previewSlot = splitRow.primaryVisualSequence.slots[0];
    if (previewSlot?.kind !== "content") throw new Error("missing split visual slot");
    const readOnlyPreview = await appRequest(page, "/authoring/visual-preview", "POST", {
      document: split.document, expectedSequenceVersion: splitRow.primaryVisualSequence.version,
      command: { kind: "set_visual_range", blockId: splitRow.id, slotId: previewSlot.id,
        startTokenId: splitRow.tokens[0]!.id, endTokenId: splitRow.tokens[1]!.id },
    });
    expect(readOnlyPreview.status).toBe(200);
    expect(readOnlyPreview.body).toMatchObject({ ok: true });
    const exact = (await appRequest(page, "/authoring/command", "POST", {
      document: split.document, command: join, splitProof: split.splitProof,
    })).body as { ok: boolean; document: ScriptDocumentV2 };
    expect(exact.ok).toBe(true);
    expect(exact.document.activeDraft.blocks).toEqual(document.document.activeDraft.blocks);

    const second = (await appRequest(page, "/authoring/command", "POST", {
      document: document.document, command: { ...splitCommand, newRowId: randomUUID() },
    })).body as { ok: boolean; document: ScriptDocumentV2; splitProof: string };
    expect(second.ok).toBe(true);
    const changed = (await appRequest(page, "/authoring/command", "POST", {
      document: second.document,
      command: { kind: "edit_narration_text", rowId: seeded.rowId, startOffset: 0, endOffset: 0,
        insertedText: "fresh ", editId: randomUUID() },
    })).body as { ok: boolean; document: ScriptDocumentV2 };
    expect(changed.ok).toBe(true);
    const stale = (await appRequest(page, "/authoring/command", "POST", {
      document: changed.document, command: { ...join, rowId: second.document.activeDraft.blocks.find(
        (block) => block.id !== seeded.rowId && block.type === "narration")?.id }, splitProof: second.splitProof,
    })).body as { ok: boolean; diagnostics: Array<{ code: string }> };
    expect(stale.ok).toBe(false);
    expect(stale.diagnostics[0]?.code).toBe("ROW_SPLIT_CONTEXT_STALE");
    await page.close();
  }, 90_000);

  it("dispatches visual edits and cue-ordered projection without bypassing D124 split history or saving", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Visual command projection protection");
    const seeded = editableDocumentFixture(projectId, "the harbor sleeps the harbor wakes", true);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const saved = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const row = saved.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (!row || row.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing visual test sequence");
    const before = await appRequest(page, "/authoring/projection", "POST", { document: saved.document });
    expect(before.status).toBe(200);
    const priorProjection = before.body as { projection: { rows: Array<{
      blockId: string; cards: Array<{ kind: string; startTokenIndex: number | null }>;
    }> } };
    const pictured = priorProjection.projection.rows.find((candidate) => candidate.blockId === row.id)?.cards ?? [];
    expect(pictured.filter((card) => card.kind === "visual").length).toBeGreaterThanOrEqual(2);
    const cueIndices = pictured.map((card) => card.startTokenIndex).filter((n): n is number => n !== null);
    expect(cueIndices).toEqual([...cueIndices].sort((a, b) => a - b));

    const splitCommand = { kind: "split_row", rowId: row.id, newRowId: randomUUID(),
      at: { beforeTokenId: row.tokens[3]!.id } };
    const split = (await appRequest(page, "/authoring/command", "POST", {
      document: saved.document, command: splitCommand,
    })).body as { ok: boolean; document: ScriptDocumentV2; splitProof: string };
    expect(split.ok).toBe(true);
    const reading = await appRequest(page, "/authoring/projection", "POST", { document: split.document });
    expect(reading.status).toBe(200); // Read-only projection preserves the immediate split proof.
    const join = { kind: "join_rows", rowId: splitCommand.newRowId, direction: "previous", words: null };
    const restored = (await appRequest(page, "/authoring/command", "POST", {
      document: split.document, command: join, splitProof: split.splitProof,
    })).body as { ok: boolean; document: ScriptDocumentV2 };
    expect(restored.ok).toBe(true);
    expect(restored.document.activeDraft.blocks).toEqual(saved.document.activeDraft.blocks);

    const splitAgain = (await appRequest(page, "/authoring/command", "POST", {
      document: saved.document, command: { ...splitCommand, newRowId: randomUUID() },
    })).body as { ok: boolean; document: ScriptDocumentV2; splitProof: string };
    expect(splitAgain.ok).toBe(true);
    const editedRow = splitAgain.document.activeDraft.blocks.find((block) => block.id === row.id);
    if (!editedRow || editedRow.type !== "narration" || !editedRow.primaryVisualSequence) {
      throw new Error("split lost the visual source row");
    }
    const visual = { kind: "add_visual_on_selection", blockId: editedRow.id,
      slotId: randomUUID(), payloadId: randomUUID(), startTokenId: editedRow.tokens[0]!.id,
      endTokenId: editedRow.tokens[1]!.id, visualType: "need_to_find" };
    const version = editedRow.primaryVisualSequence.version;
    const added = await appRequest(page, "/authoring/command", "POST", {
      document: splitAgain.document, expectedSequenceVersion: version, command: visual,
    });
    expect(added.status).toBe(200);
    const result = added.body as { ok: boolean; diagnostics: Array<{ code: string }>; document: ScriptDocumentV2;
      evidence: { afterSequenceVersions: Record<string, number> } };
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.evidence.afterSequenceVersions[editedRow.id]).toBe(version + 1);
    const staleVersion = (await appRequest(page, "/authoring/command", "POST", {
      document: result.document, expectedSequenceVersion: version, command: {
        kind: "delete_visual", blockId: editedRow.id, slotId: visual.slotId,
      },
    })).body as { ok: boolean; diagnostics: Array<{ code: string }>; document: ScriptDocumentV2 };
    expect(staleVersion.ok).toBe(false);
    expect(staleVersion.diagnostics[0]?.code).toBe("SEQUENCE_VERSION_STALE");
    expect(staleVersion.document).toEqual(result.document);
    const oldJoin = (await appRequest(page, "/authoring/command", "POST", {
      document: splitAgain.document, splitProof: splitAgain.splitProof,
      command: { ...join, rowId: splitAgain.document.activeDraft.blocks.find((candidate) =>
        candidate.id !== editedRow.id && candidate.type === "narration")?.id },
    })).body as { ok: boolean; diagnostics: Array<{ code: string }> };
    expect(oldJoin.ok).toBe(false);
    expect(oldJoin.diagnostics[0]?.code).toBe("ROW_SPLIT_CONTEXT_STALE");
    const after = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    expect(after.document).toEqual(saved.document); // Commands are pure; the separate revision-guarded PUT is required.
    await page.close();
  }, 90_000);

  it("creates, saves, reloads, restarts, exports, and preserves view settings", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const oldLaunchCode = host!.authoringLaunchCode!;
    const projectId = await createProject(page, origin, "Browser created project");
    const seeded = documentFixture(projectId);
    const initial = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect(initial.status).toBe(200);
    seeded.document.id = (initial.body as SavedDocument).document.id;
    const saved = await appRequest(page, `/authoring/projects/${projectId}/document`, "PUT", {
      expectedRevision: 0,
      clientMutationId: randomUUID(),
      document: seeded.document,
    });
    expect(saved.status).toBe(200);
    const savedAgain = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect((savedAgain.body as SavedDocument).document).toEqual(seeded.document);
    const staleSave = await appRequest(page, `/authoring/projects/${projectId}/document`, "PUT", {
      expectedRevision: 0,
      clientMutationId: randomUUID(),
      document: { ...seeded.document, title: "Stale script write" },
    });
    expect(staleSave.status).toBe(409);
    const afterConflict = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect((afterConflict.body as SavedDocument).document).toEqual(seeded.document);

    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await page.locator("#script-rows").innerText()).toContain(seeded.firstRowText);
    expect(await page.locator("#script-title").textContent()).toBe("Browser saved script");
    expect(await page.locator('[data-row-kind="visual_only"] .visual-card__type').allTextContents())
      .toEqual(["Still image", "Footage"]);

    const authoringSize = page.locator("#authoring-size");
    const thumbnailSize = page.locator("#thumbnail-size");
    expect(await authoringSize.inputValue()).toBe("100");
    expect(await thumbnailSize.inputValue()).toBe("22");
    await setSlider(page, "#authoring-size", 150);
    await setSlider(page, "#thumbnail-size", 50);
    expect(await authoringSize.inputValue()).toBe("150");
    expect(await thumbnailSize.inputValue()).toBe("50");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement)
      .getPropertyValue("--authoring-zoom").trim())).toBe("1.5");
    // Zoom applies only to the paper; the bar/slider retain the root rem scale.
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("16px");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement)
      .getPropertyValue("--thumbnail-scale").trim())).toBe("0.5");
    const thumbnail = page.locator(".visual-card__image").first();
    const thumbnailWidth = async () => await thumbnail.evaluate((element) => element.getBoundingClientRect().width);
    const halfWidth = await thumbnailWidth();
    expect(halfWidth).toBeGreaterThan(0);
    await setSlider(page, "#thumbnail-size", 100);
    await expect.poll(thumbnailWidth).toBeGreaterThan(halfWidth);
    await setSlider(page, "#thumbnail-size", 0);
    await expect.poll(thumbnailWidth).toBe(0);
    const card = page.locator(".visual-card[data-previewable='true']").first();
    await card.hover();
    const preview = card.locator(".visual-card__preview");
    await preview.waitFor({ state: "visible" });
    await page.mouse.move(0, 0);
    await preview.waitFor({ state: "hidden" });
    await card.focus();
    await preview.waitFor({ state: "visible" });
    await setSlider(page, "#thumbnail-size", 50);

    await page.locator("#project-title").fill("Saved project name");
    await page.locator("#project-title").blur();
    await expect.poll(async () => await page.locator("#save-status").textContent()).toBe("Saved");

    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await authoringSize.inputValue()).toBe("150");
    expect(await thumbnailSize.inputValue()).toBe("50");
    expect(await page.locator("#project-title").inputValue()).toBe("Saved project name");
    expect(await page.locator("#script-rows").innerText()).toContain(seeded.firstRowText);

    await restartHostAndDatabase();
    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await page.locator("#project-title").inputValue()).toBe("Saved project name");
    expect(await page.locator("#script-rows").innerText()).toContain(seeded.firstRowText);

    const openPage = await context.newPage();
    const oldLaunchResponse = openPage.waitForResponse(response => response.url() === `${origin}/authoring/session`);
    await openPage.goto(`${origin}/classic#launch=${oldLaunchCode}`);
    expect((await oldLaunchResponse).status()).toBe(401);
    await openPage.locator("#open-script-link").fill(page.url());
    await openPage.locator("#open-project-form button[type=submit]").click();
    await openPage.locator("#script-rows").waitFor({ state: "visible" });
    expect(await openPage.locator("#script-title").textContent()).toBe("Browser saved script");
    expect(await openPage.locator("#script-rows").innerText()).toContain(seeded.firstRowText);

    const exportedPath = join(directory, "browser-export.json");
    const env = {
      ...process.env,
      VERA_STT_QA_PORT: String(config.port),
      VERA_STT_QA_AUTHORING_TOKEN: authoringToken,
    };
    const exportCommand = ["--prefix", REPOSITORY_ROOT, "run", "export:script", "--", projectId, "browser-export.json"];
    const exportOptions = {
      cwd: directory,
      env,
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    };
    await execFile("npm", exportCommand, exportOptions);
    await expect(execFile("npm", exportCommand, exportOptions)).rejects.toMatchObject({ code: 73 });
    expect((await readdir(directory)).some((entry) => entry.startsWith(".vera-export-"))).toBe(false);
    const persisted = await appRequest(page, `/authoring/projects/${projectId}/document`);
    expect(persisted.status).toBe(200);
    expect(JSON.parse(await readFile(exportedPath, "utf8"))).toEqual(
      (persisted.body as SavedDocument).document,
    );
    await execFile("npm", ["run", "validate:script", "--", exportedPath], {
      cwd: REPOSITORY_ROOT,
      env,
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  }, 120_000);

  it("shows a failed save with its draft intact, retries the same mutation, and exposes stale-tab conflicts", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const firstPage = await context.newPage();
    const conflictPage = await context.newPage();
    const projectId = await createProject(firstPage, origin, "Conflict test project");
    const projectUrl = `${origin}/classic?project=${projectId}`;
    await conflictPage.goto(projectUrl);
    await conflictPage.locator("#script-rows").waitFor({ state: "visible" });

    await firstPage.locator("#project-title").fill("Name saved in first tab");
    await firstPage.locator("#project-title").blur();
    await expect.poll(async () => await firstPage.locator("#save-status").textContent()).toBe("Saved");
    const unsavedName = "Typed in stale tab";
    await conflictPage.locator("#project-title").fill(unsavedName);
    await conflictPage.locator("#project-title").blur();
    await expect.poll(async () => await conflictPage.locator("#save-status").textContent())
      .toBe("A newer project name was saved elsewhere. Your unsaved name is still here.");
    expect(await conflictPage.locator("#project-title").inputValue()).toBe(unsavedName);
    await conflictPage.locator("#conflict-open-saved").waitFor({ state: "visible" });

    const retryPage = await context.newPage();
    const retryProjectId = await createProject(retryPage, origin, "Failed save project");
    const mutationIds: string[] = [];
    await retryPage.route(`**/authoring/projects/${retryProjectId}`, async (route) => {
      const request = route.request();
      if (request.method() !== "PATCH") return await route.continue();
      const body = request.postDataJSON() as { clientMutationId: string };
      mutationIds.push(body.clientMutationId);
      if (mutationIds.length === 1) {
        return await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "service_unavailable" }),
        });
      }
      return await route.continue();
    });
    const failedDraft = "Keep this name until the retry works";
    await retryPage.locator("#project-title").fill(failedDraft);
    await retryPage.locator("#project-title").blur();
    await expect.poll(async () => await retryPage.locator("#save-status").textContent())
      .toBe("Couldn’t save the project name. Your unsaved name is still here.");
    expect(await retryPage.locator("#project-title").inputValue()).toBe(failedDraft);
    await retryPage.locator("#retry-save").waitFor({ state: "visible" });
    await retryPage.locator("#retry-save").click();
    await expect.poll(async () => await retryPage.locator("#save-status").textContent()).toBe("Saved");
    expect(mutationIds).toHaveLength(2);
    expect(mutationIds[1]).toBe(mutationIds[0]);
    expect(await retryPage.locator("#project-title").inputValue()).toBe(failedDraft);
  }, 90_000);

  it("keeps a failed script save and Retry after unchanged name blur", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Script retry project");
    const initialText = "initial narration";
    const editedText = "narration retained after failed save";
    const seeded = editableDocumentFixture(projectId, initialText);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    const mutationIds: string[] = [];
    await page.route(`**/authoring/projects/${projectId}/document`, async (route) => {
      if (route.request().method() !== "PUT") return await route.continue();
      mutationIds.push((route.request().postDataJSON() as { clientMutationId: string }).clientMutationId);
      if (mutationIds.length === 1) {
        return await route.fulfill({ status: 503, contentType: "application/json",
          body: JSON.stringify({ error: "service_unavailable" }) });
      }
      return await route.continue();
    });
    const status = page.locator("#save-status");
    const retry = page.locator("#retry-save");
    const failure = "Couldn’t save the script. Your unsaved changes are still here.";
    try {
      await editor.fill(editedText);
      await expect.poll(() => status.textContent()).toBe(failure);
      expect(await retry.isVisible()).toBe(true);
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(initialText);
      await page.locator("#project-title").focus();
      await page.locator("#project-title").blur();
      expect(await status.textContent()).toBe(failure);
      expect(await retry.isVisible()).toBe(true);
      // A real, successful name PATCH must not clear the document failure either.
      const title = page.locator("#project-title");
      const renamed = page.waitForResponse((response) => response.url() ===
        `${origin}/authoring/projects/${projectId}` && response.request().method() === "PATCH");
      await title.fill("Renamed while narration is unsaved");
      await title.blur();
      expect((await renamed).status()).toBe(200);
      expect(await status.textContent()).toBe(failure);
      expect(await retry.isVisible()).toBe(true);
      // Both independent failed mutations can coexist; Retry must target the
      // document first, then expose the outstanding name failure.
      const nameMutationIds: string[] = [];
      await page.route(`**/authoring/projects/${projectId}`, async (route) => {
        if (route.request().method() !== "PATCH") return await route.continue();
        nameMutationIds.push((route.request().postDataJSON() as { clientMutationId: string }).clientMutationId);
        if (nameMutationIds.length === 1) return await route.fulfill({ status: 503,
          contentType: "application/json", body: JSON.stringify({ error: "service_unavailable" }) });
        return await route.continue();
      });
      const failedName = page.waitForResponse((response) => response.url() ===
        `${origin}/authoring/projects/${projectId}` && response.request().method() === "PATCH");
      await title.fill("Second name retained for retry");
      await title.blur();
      expect((await failedName).status()).toBe(503);
      expect(await status.textContent()).toBe(failure);
      await retry.click();
      await expect.poll(() => status.textContent()).toBe("Couldn’t save the project name. Your unsaved name is still here.");
      expect(await retry.isVisible()).toBe(true);
      expect(mutationIds).toHaveLength(2);
      expect(mutationIds[1]).toBe(mutationIds[0]);
      await retry.click();
      await expect.poll(() => status.textContent()).toBe("Saved");
      expect(mutationIds).toHaveLength(2);
      expect(mutationIds[1]).toBe(mutationIds[0]);
      expect(nameMutationIds).toHaveLength(2);
      expect(nameMutationIds[1]).toBe(nameMutationIds[0]);
      expect(await retry.isVisible()).toBe(false);
      await page.reload();
      await expect.poll(() => editorText(editor)).toBe(editedText);
      expect(await title.inputValue()).toBe("Second name retained for retry");
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(editedText);
    } finally {
      await page.close();
    }
  }, 90_000);

  it("keeps the save status pending when a PUT finishes before a queued command", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Queued save project");
    const seeded = multiNarrationDocumentFixture(projectId, ["first row", "second row"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    const musicWarningResponse = () => page.waitForResponse((response) =>
      response.url() === `${origin}/authoring/projects/${projectId}/music-warnings`);
    const initialWarnings = musicWarningResponse();
    await page.goto(`${origin}/classic?project=${projectId}`);
    await initialWarnings;
    let releasePut: () => void = () => undefined;
    const heldPut = new Promise<void>((resolve) => { releasePut = resolve; });
    let releaseCommand: () => void = () => undefined;
    const heldCommand = new Promise<void>((resolve) => { releaseCommand = resolve; });
    let puts = 0;
    let commands = 0;
    await page.route(`**/authoring/projects/${projectId}/document`, async (route) => {
      if (route.request().method() === "PUT" && ++puts === 1) await heldPut;
      await route.continue();
    });
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() === "POST" && ++commands === 2) await heldCommand;
      await route.continue();
    });
    const status = page.locator("#save-status");
    try {
      await page.locator(`[data-row-id="${seeded.rowIds[0]}"] [data-narration-editor]`).fill("first row saved");
      await expect.poll(() => puts).toBe(1);
      await page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`).fill("second row queued");
      await expect.poll(() => commands).toBe(2);
      // A music-warning refresh is requested by the browser after processing the PUT receipt.
      const receiptProcessed = musicWarningResponse();
      releasePut();
      await receiptProcessed;
      expect(await status.textContent()).toBe("Saving…");
      await page.locator("#project-title").focus();
      await page.locator("#project-title").blur();
      expect(await status.textContent()).toBe("Saving…");
      releaseCommand();
      await expect.poll(() => status.textContent()).toBe("Saved");
      expect((await narrationRowsFromApi(page, projectId)).map((row) => row.text))
        .toEqual(["first row saved", "second row queued"]);
      expect(puts).toBe(2);
    } finally {
      releasePut();
      releaseCommand();
      await page.close();
    }
  }, 90_000);

  it("edits repeated and Unicode narration, keeps visual anchors, undoes by keyboard and button, and reloads", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Narration editing project");
    const initialText = "the harbor sleeps the harbor wakes";
    const seeded = editableDocumentFixture(projectId, initialText, true);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    await editor.waitFor({ state: "visible" });
    expect(await editorText(editor)).toBe(initialText);

    const repeatedEdit = "the harbor sleeps the old harbor wakes";
    await editor.fill(repeatedEdit);
    await waitForNarrationText(page, projectId, seeded.rowId, repeatedEdit);
    const repeatedRow = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(repeatedRow?.tokens.map((token) => token.value)).toEqual([
      "the", "harbor", "sleeps", "the", "old", "harbor", "wakes",
    ]);
    const secondVisual = repeatedRow?.primaryVisualSequence?.slots[1];
    expect(secondVisual?.kind).toBe("content");
    if (secondVisual?.kind === "content") {
      expect(secondVisual.boundaryBefore).toMatchObject({
        kind: "spoken_word",
        anchor: { tokenId: seeded.anchorTokenId, quotedWord: "harbor" },
      });
    }

    const unicodeEdit = `${repeatedEdit} שלום 東京`;
    await editor.fill(unicodeEdit);
    await waitForNarrationText(page, projectId, seeded.rowId, unicodeEdit);
    const unicodeRow = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(unicodeRow?.tokens.map((token) => token.value).slice(-2)).toEqual(["שלום", "東京"]);

    await editor.press(process.platform === "darwin" ? "Meta+Z" : "Control+Z");
    await waitForNarrationText(page, projectId, seeded.rowId, repeatedEdit);
    expect(await editorText(editor)).toBe(repeatedEdit);

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await waitForNarrationText(page, projectId, seeded.rowId, initialText);
    expect(await editorText(editor)).toBe(initialText);

    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const reloadedRow = page.locator(`[data-row-id="${seeded.rowId}"]`);
    await expect.poll(async () => await editorText(reloadedRow.locator("[data-narration-editor]"))).toBe(initialText);
    expect(await reloadedRow.locator(".visual-card").count()).toBe(2);
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#1194 draws overlapping sounds on r11 rails and names a fifth one before the Build at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, `Overlapping sounds ${viewport.width}`);
        const seeded = multiNarrationDocumentFixture(projectId, ["one two three four", "five six seven eight"]);
        const [first, second] = seeded.rowIds as [string, string];
        const edge = (blockId: string, side: "start" | "end") => ({ kind: "row_edge" as const, blockId, edge: side });
        const sound = (n: number, from: string, through: string) => ({ id: randomUUID(), startRowId: from, endRowId: through,
          source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
            researchSelection: { researchProjectId: randomUUID(), sourceId: randomUUID(), sourceVersion: 1, itemId: randomUUID(),
              itemVersion: 1, title: `Take ${n}`, startMs: 0, endMs: 60_000, playbackHash: "sha256:" + "1".repeat(64) },
            contentHash: `sha256:${createHash("sha256").update(`take ${n}`).digest("hex")}` },
          settings: { gainDb: -12 },
          timing: { sourceInFrame: 0, timelineIn: edge(from, "start"), timelineOut: edge(through, "end") } });
        const long = sound(1, first, second), over = sound(2, second, second);
        seeded.document.rowAudioSpans = [long, over];
        await saveDocumentFixture(page, projectId, seeded.document);
        await page.goto(`${origin}/next/?project=${projectId}`);
        // Measured once loading is over: the Library's arrival draws the script again.
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        const spine = (id: string) => page.locator(`[data-z23-part="spine"][data-z23-bed="${id}"]`);
        await expect.poll(() => spine(over.id).count()).toBe(1);
        // r11: `right: 2 + rail * 12`, a 2 px rail with 5 px of padding on each side.
        // The first rail is S03 r36's locked region, which sits at 0 px at 1024.
        const rail = (id: string) => spine(id).evaluateAll(nodes => nodes.map(node => {
          const css = getComputedStyle(node);
          return [css.right, css.width, css.paddingLeft, css.paddingRight, css.backgroundColor];
        }));
        expect(await rail(long.id)).toEqual(Array(2).fill([viewport.width === 1280 ? "2px" : "0px", "2px", "5px", "5px", "rgb(110, 75, 143)"]));
        expect(await rail(over.id)).toEqual([["14px", "2px", "5px", "5px", "rgb(110, 75, 143)"]]);
        expect(await page.locator(".z23-sound-crowd").count()).toBe(0);
        if (process.env.VERA_SOUND_SHOTS) await page.screenshot({ path: `${process.env.VERA_SOUND_SHOTS}/rails-${viewport.width}.png` });

        const crowd = [1, 2, 3, 4, 5].map(n => sound(n, first, first));
        const crowdProject = await createProject(page, origin, `Five sounds ${viewport.width}`);
        const crowded = multiNarrationDocumentFixture(crowdProject, ["one two three four", "five six seven eight"]);
        crowded.document.rowAudioSpans = crowd.map(span => ({ ...span, startRowId: crowded.rowIds[0]!, endRowId: crowded.rowIds[0]!,
          timing: { ...span.timing, timelineIn: edge(crowded.rowIds[0]!, "start"), timelineOut: edge(crowded.rowIds[0]!, "end") } }));
        await saveDocumentFixture(page, crowdProject, crowded.document);
        const told = "About 5 sounds play at once here: Take 1, Take 2, Take 3, Take 4, Take 5. VERA can build 4 at a time. Move, trim or remove one before you build.";
        await page.goto(`${origin}/classic?project=${crowdProject}`);
        await expect.poll(() => page.locator("[data-sound-crowd]").allTextContents()).toEqual([told]);
        await page.goto(`${origin}/next/?project=${crowdProject}`);
        await expect.poll(() => page.locator(".z23-sound-crowd").allTextContents()).toEqual([told]);
        if (process.env.VERA_SOUND_SHOTS) await page.screenshot({ path: `${process.env.VERA_SOUND_SHOTS}/crowd-${viewport.width}.png` });
      } finally { await page.close(); }
    }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#802 edits and undoes an exact saved Effects occurrence at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, `Saved effect ${viewport.width}`);
        const seeded = multiNarrationDocumentFixture(projectId, ["one echo echo four", "five six seven eight"]);
        const row = seeded.document.activeDraft.blocks.find(item => item.id === seeded.rowIds[0]);
        if (row?.type !== "narration") throw new Error("missing fixture row");
        const point = (i: number) => ({ kind: "word" as const, anchor: { blockId: row.id,
          tokenId: row.tokens[i]!.id, quotedWord: row.tokens[i]!.value, affinity: "before" as const, anchorVersion: row.version } });
        const cueId = randomUUID();
        const selection = audioFixtures.find(item => item.status === "candidate" && item.selection.role === "sound_effect")!.selection;
        const researchSelection = { researchProjectId: selection.researchProjectId, sourceId: selection.sourceId,
          sourceVersion: 2, itemId: selection.itemId, itemVersion: selection.itemVersion, title: selection.title,
          startMs: selection.startMs, endMs: selection.endMs, playbackHash: "sha256:" + "1".repeat(64) };
        const original = { id: cueId, role: "effects" as const, startRowId: row.id, endRowId: row.id,
          source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1, researchSelection,
            contentHash: `sha256:${createHash("sha256").update("generated effect").digest("hex")}` },
          settings: { gainDb: -12 }, timing: { sourceInFrame: 2, sourceOutFrame: 20, timelineIn: point(1) } };
        const neighbour = { ...original, id: randomUUID(), timing: { ...original.timing, timelineIn: point(3) } };
        const duplicate = { ...original, id: randomUUID() };
        seeded.document.rowAudioSpans = [neighbour, original, duplicate];
        await saveDocumentFixture(page, projectId, seeded.document);
        await page.goto(`${origin}/classic?project=${projectId}`);
        const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const spans = async () => (await load()).document.rowAudioSpans;
        const marker = page.locator(`[data-audio-cue="${cueId}"][data-audio-endpoint="timelineIn"]`);
        const panel = page.locator(`[data-audio-occurrence="${cueId}"]`);
        const echoLabel = `Sound: ${selection.title} at “echo”`;
        const fourLabel = `Sound: ${selection.title} at “four”`;
        const panels = page.locator(".row-audio-control");
        const panelByLabel = (label: string) => panels.filter({ has: page.getByText(label, { exact: true }) });
        await expect.poll(() => panels.locator("strong").allTextContents()).toEqual([echoLabel, echoLabel + " (2)", fourLabel]);
        await expect.poll(() => panelByLabel(echoLabel).getAttribute("data-audio-occurrence")).toBe(cueId);
        await expect.poll(() => panelByLabel(echoLabel + " (2)").getAttribute("data-audio-occurrence")).toBe(duplicate.id);
        await expect.poll(() => panelByLabel(fourLabel).getAttribute("data-audio-occurrence")).toBe(neighbour.id);
        await expect.poll(() => marker.getAttribute("aria-label")).toBe(echoLabel + " starts at before “echo” in “one … four”");
        await expect.poll(() => page.locator(`[data-audio-cue="${duplicate.id}"]`).getAttribute("aria-label"))
          .toBe(echoLabel + " (2) starts at before “echo” in “one … four”");
        await expect.poll(() => marker.getAttribute("data-audio-token")).toBe(row.tokens[1]!.id);
        const baseline = await load();
        const rejectedCommand = { document: baseline.document, expectedRowEditRevision: baseline.document.rowEditRevision ?? 0,
          command: { kind: "edit_saved_row_audio", cueId, expectedRevision: baseline.document.rowEditRevision ?? 0,
            edit: { kind: "gain", gainDb: -24 } } };
        audioStale = true;
        try {
          const unavailable = await appRequest(page, "/authoring/command", "POST", rejectedCommand);
          expect(unavailable.status).toBe(409);
          expect(unavailable.body).toMatchObject({ error: "research_audio_unavailable" });
          expect(await load()).toEqual(baseline);
        } finally { audioStale = false; }
        researchVisible = false;
        try {
          const denied = await appRequest(page, "/authoring/command", "POST", rejectedCommand);
          expect(denied.status).toBe(403);
          expect(denied.body).toMatchObject({ error: "research_project_forbidden" });
          expect(await load()).toEqual(baseline);
        } finally { researchVisible = true; }
        expect(await page.locator("#undo").isEnabled()).toBe(false);
        await marker.focus();
        await marker.press("ArrowRight");
        await marker.press("Escape");
        expect(await load()).toEqual(baseline);
        await marker.press("ArrowRight");
        await marker.press("Enter");
        const moved = { ...original, timing: { ...original.timing, timelineIn: point(2) } };
        await expect.poll(spans).toEqual([neighbour, moved, duplicate]);
        await panel.getByRole("radio", { name: "Low" }).check();
        const gained = { ...moved, settings: { gainDb: -12, level: "low" as const } };
        await expect.poll(spans).toEqual([neighbour, gained, duplicate]);
        const trim = panel.getByRole("form", { name: "Sound trim" });
        await trim.getByRole("spinbutton").nth(0).fill("4");
        await trim.getByRole("spinbutton").nth(1).fill("17");
        await trim.getByRole("button", { name: "Save Sound trim" }).click();
        const trimmed = { ...gained, timing: { ...gained.timing, sourceInFrame: 4, sourceOutFrame: 17 } };
        await expect.poll(spans).toEqual([neighbour, trimmed, duplicate]);
        expect((await load()).revision).toBe(baseline.revision + 3);
        // The moved occurrence is now the second visible "echo" label in script order.
        await expect.poll(() => panelByLabel(echoLabel + " (2)").getAttribute("data-audio-occurrence")).toBe(cueId);
        await panelByLabel(echoLabel + " (2)").getByRole("button", { name: "Remove Sound" }).click();
        await expect.poll(spans).toEqual([neighbour, duplicate]);
        await page.getByRole("button", { name: "Undo Remove Sound" }).click();
        await expect.poll(spans).toEqual([neighbour, trimmed, duplicate]);
        await expect.poll(() => panels.locator("strong").allTextContents()).toEqual([echoLabel, echoLabel + " (2)", fourLabel]);
        await expect.poll(() => panelByLabel(echoLabel + " (2)").getAttribute("data-audio-occurrence")).toBe(cueId);
        await page.reload();
        await expect.poll(spans).toEqual([neighbour, trimmed, duplicate]);
        await expect.poll(() => marker.getAttribute("data-audio-token")).toBe(row.tokens[2]!.id);
      } finally { await page.close(); }
    }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#765 repositions saved music brackets on exact words and row edges at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, `Saved music ${viewport.width}`);
        const seeded = multiNarrationDocumentFixture(projectId, ["one echo echo four", "five six seven eight"]);
        const first = seeded.document.activeDraft.blocks.find(row => row.id === seeded.rowIds[0]);
        const last = seeded.document.activeDraft.blocks.find(row => row.id === seeded.rowIds[1]);
        const hold = seeded.document.activeDraft.blocks.find(row => row.type === "visual_only");
        if (first?.type !== "narration" || last?.type !== "narration" || hold?.type !== "visual_only") throw new Error("missing fixture rows");
        delete hold.additionalVisuals;
        hold.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 4000 };
        seeded.document.activeDraft.blocks = [first, hold, last];
        const pin = (row: typeof first, index: number, affinity: "before" | "after") => ({
          kind: "word" as const, anchor: { blockId: row.id, tokenId: row.tokens[index]!.id,
            quotedWord: row.tokens[index]!.value, affinity, anchorVersion: row.version },
        });
        const cueId = randomUUID();
        const original = { id: cueId, startRowId: first.id, endRowId: last.id,
          source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1, contentHash: `sha256:${createHash("sha256").update("generated music").digest("hex")}` },
          settings: { gainDb: -12, fadeOutMs: 500 },
          timing: { sourceInFrame: 12, timelineIn: pin(first, 1, "before"), timelineOut: pin(last, 0, "after") } };
        const effectId = randomUUID();
        seeded.document.rowAudioSpans = [original, {
          id: effectId, role: "effects", startRowId: first.id, endRowId: first.id,
          source: original.source, settings: { gainDb: -12 },
          timing: { sourceInFrame: 2, sourceOutFrame: 8, timelineIn: pin(first, 0, "before") },
        }];
        await saveDocumentFixture(page, projectId, seeded.document);
        await page.goto(`${origin}/classic?project=${projectId}`);
        const start = page.locator(`[data-music-cue="${cueId}"][data-music-endpoint="timelineIn"]`);
        const end = page.locator(`[data-music-cue="${cueId}"][data-music-endpoint="timelineOut"]`);
        const editor = page.locator(`[data-row-id="${first.id}"] [data-narration-editor]`);
        const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const cue = async () => (await load()).document.rowAudioSpans![0];
        await expect.poll(() => start.getAttribute("data-music-token")).toBe(first.tokens[1]!.id);
        await expect.poll(() => end.getAttribute("data-music-token")).toBe(last.tokens[0]!.id);
        expect(await page.locator(`[data-music-cue="${effectId}"]`).count()).toBe(0);
        expect(await editorText(editor)).toBe(first.text);
        await end.focus();
        expect(await end.getAttribute("aria-label")).toContain("ends at after “five”");
        await expect.poll(() => end.locator(".music-bracket-label").isVisible()).toBe(true);

        const baseline = await load();
        await start.focus();
        await start.press("ArrowRight");
        expect(await start.getAttribute("data-music-token")).toBe(first.tokens[2]!.id);
        await start.press("Escape");
        expect(await start.getAttribute("data-music-token")).toBe(first.tokens[1]!.id);
        expect(await load()).toEqual(baseline);
        expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
        expect(await page.locator("#undo").isDisabled()).toBe(true);

        // A real pointer move between two identical words chooses the exact token.
        // At persisted 150% zoom, keyboard focus can leave the bracket behind
        // the sticky toolbar. Intersection with the viewport alone does not
        // establish that a real pointer can reach it. Center it in the visible
        // script and let Playwright verify pointer actionability before taking
        // both coordinates (scrolling after either would invalidate them).
        await start.evaluate(node => node.scrollIntoView({ block: "center", inline: "nearest" }));
        await start.hover();
        const target = await editor.evaluate((node, offset) => {
          const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let remaining = offset, text = walker.nextNode();
          while (text && remaining > (text.textContent?.length ?? 0)) {
            remaining -= text.textContent?.length ?? 0; text = walker.nextNode();
          }
          if (!text) throw new Error("missing pointer target");
          const range = node.ownerDocument.createRange();
          range.setStart(text, remaining); range.collapse(true);
          const rect = range.getBoundingClientRect();
          return { x: rect.left, y: rect.top + rect.height / 2 };
        }, first.tokens[2]!.startOffset);
        const bounds = await start.boundingBox();
        if (!bounds) throw new Error("missing music bracket");
        expect(await start.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest(".music-bracket") === node;
        })).toBe(true);
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(target.x, target.y, { steps: 10 });
        expect(await start.getAttribute("data-music-token")).toBe(first.tokens[2]!.id);
        await page.mouse.up();
        await expect.poll(cue).toEqual({ ...original, timing: { ...original.timing, timelineIn: pin(first, 2, "before") } });
        expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Adjust music bracket"]);
        await page.getByRole("button", { name: "Undo Adjust music bracket" }).click();
        await expect.poll(cue).toEqual(original);
        await expect.poll(() => start.getAttribute("data-music-token")).toBe(first.tokens[1]!.id);

        // The wordless row is between the two narration rows in authored order.
        await start.focus();
        for (let i = 0; i < 3; i++) await start.press("ArrowRight");
        expect(await start.getAttribute("data-music-row")).toBe(hold.id);
        expect(await start.getAttribute("data-music-affinity")).toBe("start");
        await start.press("Enter");
        const inPoint = { kind: "row_edge", blockId: hold.id, edge: "start" };
        await expect.poll(cue).toMatchObject({ timing: { timelineIn: inPoint } });
        await expect.poll(() => start.getAttribute("data-music-row")).toBe(hold.id);
        await end.focus();
        await end.press("ArrowLeft");
        expect(await end.getAttribute("data-music-row")).toBe(hold.id);
        expect(await end.getAttribute("data-music-affinity")).toBe("end");
        await end.press("Enter");
        const outPoint = { kind: "row_edge", blockId: hold.id, edge: "end" };
        const expected = { ...original, timing: { ...original.timing, timelineIn: inPoint, timelineOut: outPoint } };
        await expect.poll(cue).toEqual(expected);
        const saved = await load();
        expect(saved.document.activeDraft.blocks).toEqual(seeded.document.activeDraft.blocks);
        expect(await page.locator("#undo-history li").count()).toBe(2);
        await expect.poll(() => end.getAttribute("data-music-row")).toBe(hold.id);
        await end.focus();
        await end.press("ArrowLeft"); // same start boundary is a zero-length cue
        await end.press("Enter");
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("start must precede its end");
        expect(await load()).toEqual(saved);
        expect(await page.locator("#undo-history li").count()).toBe(2);
        await page.reload();
        await expect.poll(() => start.getAttribute("data-music-row")).toBe(hold.id);
        await expect.poll(() => end.getAttribute("data-music-row")).toBe(hold.id);
        expect(await start.getAttribute("data-music-affinity")).toBe("start");
        expect(await end.getAttribute("data-music-affinity")).toBe("end");
        expect(await cue()).toEqual(expected);

        // A deleted word anchor remains a review state, never an adjacent marker.
        const stale = structuredClone(saved.document);
        stale.rowAudioSpans![0]!.timing = { ...original.timing,
          timelineIn: { ...pin(first, 1, "before"), anchor: { ...pin(first, 1, "before").anchor, tokenId: randomUUID() } } };
        await saveDocumentFixture(page, projectId, stale);
        await page.reload();
        await expect.poll(() => page.locator(".music-bracket-review").textContent()).toContain("start anchor needs review");
        expect(await start.count()).toBe(0);
        expect(await cue()).toEqual(stale.rowAudioSpans![0]);
      } finally { await page.close(); }
    }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#818 independently reaches touching music endpoints at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, `Touching music ${viewport.width}`);
        const seeded = multiNarrationDocumentFixture(projectId, ["one two three four", "five six seven eight"]);
        const first = seeded.document.activeDraft.blocks.find(row => row.id === seeded.rowIds[0]);
        const last = seeded.document.activeDraft.blocks.find(row => row.id === seeded.rowIds[1]);
        const hold = seeded.document.activeDraft.blocks.find(row => row.type === "visual_only");
        if (first?.type !== "narration" || last?.type !== "narration" || hold?.type !== "visual_only") throw new Error("missing fixture rows");
        delete hold.additionalVisuals;
        hold.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 4000 };
        seeded.document.activeDraft.blocks = [first, hold, last];
        const pin = (row: typeof first, index: number, affinity: "before" | "after") => ({
          kind: "word" as const, anchor: { blockId: row.id, tokenId: row.tokens[index]!.id,
            quotedWord: row.tokens[index]!.value, affinity, anchorVersion: row.version },
        });
        const shared = { kind: "row_edge" as const, blockId: hold.id, edge: "start" as const };
        const source = { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
          contentHash: `sha256:${createHash("sha256").update("generated touching music").digest("hex")}` };
        const left = { id: randomUUID(), startRowId: first.id, endRowId: hold.id, source, settings: { gainDb: -12 },
          timing: { sourceInFrame: 0, timelineIn: pin(first, 0, "before"), timelineOut: shared } };
        const right = { id: randomUUID(), startRowId: hold.id, endRowId: last.id, source, settings: { gainDb: -12 },
          timing: { sourceInFrame: 0, timelineIn: shared, timelineOut: pin(last, 3, "after") } };
        seeded.document.rowAudioSpans = [left, right];
        await saveDocumentFixture(page, projectId, seeded.document);
        const commands: unknown[] = [];
        page.on("request", request => {
          if (new URL(request.url()).pathname === "/authoring/command" && request.method() === "POST") {
            commands.push((request.postDataJSON() as { command: unknown }).command);
          }
        });
        await page.goto(`${origin}/classic?project=${projectId}`);
        const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const leftEnd = page.locator(`[data-music-cue="${left.id}"][data-music-endpoint="timelineOut"]`);
        const rightStart = page.locator(`[data-music-cue="${right.id}"][data-music-endpoint="timelineIn"]`);
        await leftEnd.waitFor({ state: "visible" });
        await rightStart.waitFor({ state: "visible" });
        const original = await load();
        expect(original.document.rowAudioSpans).toEqual([left, right]);

        const hitCenter = async (handle: Locator) => {
          await handle.scrollIntoViewIfNeeded();
          return handle.evaluate(node => {
            const box = node.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            return { x, y, hit: document.elementFromPoint(x, y)?.closest(".music-bracket") === node };
          });
        };
        for (const [handle, name, key] of [[leftEnd, "Sound 1 ends at the start of", "ArrowLeft"],
          [rightStart, "Sound 2 starts at the start of", "ArrowRight"]] as const) {
          expect(await handle.getAttribute("aria-label")).toContain(name);
          expect(await handle.getAttribute("aria-keyshortcuts")).toBe("ArrowLeft ArrowRight Home End Enter Escape");
          expect(await handle.getAttribute("data-music-row")).toBe(hold.id);
          expect(await handle.getAttribute("data-music-affinity")).toBe("start");
          expect((await hitCenter(handle)).hit, name).toBe(true);
          await handle.focus();
          await handle.press(key);
          expect(await handle.getAttribute("data-pending")).toBe("true");
          await handle.press("Escape");
          expect(await handle.getAttribute("data-music-affinity")).toBe("start");
          expect(await load()).toEqual(original);
        }
        expect(commands).toEqual([]);

        const holdCell = page.locator(`[data-row-id="${hold.id}"] .narration-cell`);
        const firstEditor = page.locator(`[data-row-id="${first.id}"] [data-narration-editor]`);
        const leftTarget = pin(first, 1, "after");
        const rightTarget = { ...shared, edge: "end" as const };
        const wordTarget = () => firstEditor.evaluate((node, offset) => {
          const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let remaining = offset, text = walker.nextNode();
          while (text && remaining > (text.textContent?.length ?? 0)) {
            remaining -= text.textContent?.length ?? 0; text = walker.nextNode();
          }
          if (!text) throw new Error("missing pointer target");
          const range = node.ownerDocument.createRange();
          range.setStart(text, remaining); range.collapse(true);
          const box = range.getBoundingClientRect();
          return { x: box.left, y: box.top + box.height / 2 };
        }, first.tokens[1]!.endOffset);
        const edgeTarget = () => holdCell.evaluate(node => {
          const box = node.getBoundingClientRect();
          return { x: box.right - 24, y: box.top + 20 };
        });
        for (const [handle, cue, endpoint, point, target] of [
          [leftEnd, left, "timelineOut", leftTarget, wordTarget],
          [rightStart, right, "timelineIn", rightTarget, edgeTarget],
        ] as const) {
          const before = await load();
          const count = commands.length;
          const start = await hitCenter(handle);
          expect(start.hit).toBe(true);
          const end = await target();
          await page.mouse.move(start.x, start.y);
          await page.mouse.down();
          await page.mouse.move(end.x, end.y, { steps: 10 });
          expect(await handle.getAttribute("data-pending")).toBe("true");
          expect(await load()).toEqual(before);
          expect(commands).toHaveLength(count);
          await page.mouse.up();
          await expect.poll(async () => (await load()).document.rowAudioSpans).toEqual(
            [left, right].map(span => span.id === cue.id ? { ...span, timing: { ...span.timing, [endpoint]: point } } : span));
          expect(commands.slice(count)).toEqual([{ kind: "move_music_cue_endpoint", cueId: cue.id, endpoint,
            point, expectedRevision: before.document.rowEditRevision ?? 0 }]);
          expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Adjust music bracket"]);
          await page.getByRole("button", { name: "Undo Adjust music bracket" }).click();
          await expect.poll(async () => (await load()).document.rowAudioSpans).toEqual([left, right]);
          await expect.poll(() => handle.getAttribute("data-music-affinity")).toBe("start");
          expect(await page.locator("#undo").isDisabled()).toBe(true);
        }
      } finally { await page.close(); }
    }, 90_000);

  it("adjusts Folded Letter brackets by keyboard and pointer; whole OC crosses in one Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1024, height: 768 });
    const projectId = await createProject(page, origin, "Folded Letter bracket controls");
    const seeded = foldedLetterRangeFixture(projectId);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    const end = row.locator(`[data-range-slot="${seeded.firstSlotId}"][data-range-edge="end"]`);
    const second = row.locator(`[data-range-slot="${seeded.secondSlotId}"][data-range-edge="start"]`);
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("9");
    await expect.poll(async () => await second.getAttribute("data-word-index")).toBe("18");
    expect(await editorText(editor)).toBe(seeded.firstRowText);
    expect(await row.locator(".narration-range-overlay").getAttribute("contenteditable")).toBe("false");
    const originalRow = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!originalRow?.primaryVisualSequence) throw new Error("missing original Folded Letter sequence");
    const originalSequence = originalRow.primaryVisualSequence;

    // Keyboard arrows only preview. Enter sends exactly one range command.
    await end.focus();
    await end.press("ArrowLeft");
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("8");
    expect(await narrationRowFromApi(page, projectId, seeded.rowId)).toEqual(originalRow);
    await end.press("Enter");
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.version).toBe(originalSequence.version + 1);
    const narrowed = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(narrowed?.primaryVisualSequence?.slots.find((slot) => slot.id === seeded.secondSlotId))
      .toEqual(originalSequence.slots.find((slot) => slot.id === seeded.secondSlotId));
    const saved = (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
    const projected = await appRequest(page, "/authoring/projection", "POST", { document: saved.document });
    const projectedRow = (projected.body as { projection: { rows: Array<{ blockId: string; cards: Array<{
      kind: string; framing: string | null; startTokenIndex: number | null; endTokenIndexExclusive: number | null;
    }> }> } }).projection.rows.find((item) => item.blockId === seeded.rowId);
    expect(projectedRow?.cards.map((item) => [item.kind, item.startTokenIndex, item.endTokenIndexExclusive]))
      .toEqual([["visual", 0, 8], ["on_camera", 8, 18], ["visual", 18, 26]]);
    expect(projectedRow?.cards[1]?.framing).toBe("tight");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Adjust visual range"]);
    await page.getByRole("button", { name: "Undo Adjust visual range" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual(originalSequence);
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("9");

    // Pointer snapping reaches the last OC word; the model removes that whole
    // passage without shifting the untouched second still.
    const target = await editor.evaluate((node, offset) => {
      const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let remaining = offset;
      let text = walker.nextNode();
      while (text && remaining > (text.textContent?.length ?? 0)) {
        remaining -= text.textContent?.length ?? 0;
        text = walker.nextNode();
      }
      if (!text) throw new Error("missing target word");
      const range = node.ownerDocument.createRange();
      range.setStart(text, remaining);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2 };
    }, originalRow.tokens[17]!.endOffset);
    const bounds = await end.boundingBox();
    if (!bounds) throw new Error("bracket has no pointer target");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 10 });
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("18");
    await page.mouse.up();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.version).toBe(originalSequence.version + 1);
    const expanded = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(expanded?.primaryVisualSequence?.slots.some((slot) => slot.id === seeded.cameraSlotId)).toBe(false);
    expect(expanded?.primaryVisualSequence?.slots.find((slot) => slot.id === seeded.secondSlotId))
      .toEqual(originalSequence.slots.find((slot) => slot.id === seeded.secondSlotId));
    expect(await row.locator('.visual-card[data-kind="on-camera"]').count()).toBe(0);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Adjust visual range"]);
    await page.getByRole("button", { name: "Undo Adjust visual range" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual(originalSequence);
    expect(await editorText(editor)).toBe(seeded.firstRowText);

    // Bracket decorations don't enter the editable UTF-16 text or selection.
    await selectText(editor, 2, 15);
    expect(await editor.evaluate((node) => node.ownerDocument.getSelection()?.toString())).toBe("folded letter");
    expect(await editorText(editor)).toBe(seeded.firstRowText);
    await page.close();
  }, 90_000);

  it("D192 clamps bracket gestures while Reselect still makes room for the full selection", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "D192 generated bracket neighbours");
    const seeded = foldedLetterRangeFixture(projectId);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    const handle = (slotId: string, edge: string) =>
      row.locator(`[data-range-slot="${slotId}"][data-range-edge="${edge}"]`);
    const end = handle(seeded.firstSlotId, "end");
    const secondStart = handle(seeded.secondSlotId, "start");
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("9");
    await expect.poll(async () => await secondStart.getAttribute("data-word-index")).toBe("18");
    const original = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!original?.primaryVisualSequence) throw new Error("missing D192 original sequence");
    const sequence = original.primaryVisualSequence;

    const checkAndUndo = async (firstEnd: number, secondBegin: number) => {
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
        ?.primaryVisualSequence?.version).toBe(sequence.version + 1);
      await expect.poll(async () => await end.getAttribute("data-word-index")).toBe(String(firstEnd));
      await expect.poll(async () => await secondStart.getAttribute("data-word-index")).toBe(String(secondBegin));
      const saved = await narrationRowFromApi(page, projectId, seeded.rowId);
      expect(saved?.primaryVisualSequence?.slots.some((slot) => slot.id === seeded.cameraSlotId)).toBe(false);
      expect(saved?.primaryVisualSequence?.slots.some((slot) => slot.id === seeded.firstSlotId)).toBe(true);
      expect(saved?.primaryVisualSequence?.slots.some((slot) => slot.id === seeded.secondSlotId)).toBe(true);
      expect(saved?.unattachedVisuals ?? []).toEqual(original.unattachedVisuals ?? []);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Adjust visual range"]);
      await page.getByRole("button", { name: "Undo Adjust visual range" }).click();
      await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence).toEqual(sequence);
      await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("9");
      await expect.poll(async () => await secondStart.getAttribute("data-word-index")).toBe("18");
    };

    await end.press("End");
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("25");
    await end.press("ArrowRight");
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("25");
    await end.press("Enter");
    await checkAndUndo(25, 25);

    // A real pointer drag all the way to the end of the row must stop at 25.
    const bounds = await end.boundingBox();
    const last = await handle(seeded.secondSlotId, "end").boundingBox();
    if (!bounds || !last) throw new Error("missing D192 pointer handles");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 12 });
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("25");
    await page.mouse.up();
    await checkAndUndo(25, 25);

    await secondStart.press("Home");
    await expect.poll(async () => await secondStart.getAttribute("data-word-index")).toBe("9");
    await secondStart.press("Enter");
    await checkAndUndo(9, 9);

    // Explicit Reselect is still allowed to displace a visual and offers Undo.
    const card = row.locator(`.visual-card[data-slot-id="${seeded.firstSlotId}"]`);
    const reselect = card.locator("[data-reselect-open='button']");
    await card.focus();
    await reselect.click();
    await expect.poll(async () => await row.locator("[data-reselect-panel]").isVisible()).toBe(true);
    await selectText(editor, original.tokens[0]!.startOffset, original.tokens.at(-1)!.endOffset);
    await editor.press("Enter");
    const set = row.locator("[data-reselect-set]");
    await expect.poll(async () => await set.isVisible() && await set.isEnabled()).toBe(true);
    await set.click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.unattachedVisuals?.map((visual) => visual.slotId)).toEqual([seeded.secondSlotId]);
    await expect.poll(async () => await end.getAttribute("data-word-index")).toBe("26");
    await page.getByRole("button", { name: "Undo Set visual range" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence).toEqual(sequence);
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.unattachedVisuals ?? []).toEqual(original.unattachedVisuals ?? []);
    await page.close();
  }, 90_000);

  it("Reselects Amber Lantern with six native word steps, Enter review, and one Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "Amber Lantern Reselect");
    const seeded = foldedLetterRangeFixture(projectId,
      "The amber lantern was never far from the crowded garden. When I returned it became a signal for friends by the quiet gate. Someone found a small handwritten story beside it.");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const card = row.locator(`.visual-card[data-slot-id="${seeded.firstSlotId}"]`);
    const button = card.locator("[data-reselect-open='button']");
    await button.waitFor({ state: "attached" });
    await card.focus();
    await expect.poll(async () => await button.isVisible()).toBe(true);
    const original = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!original?.primaryVisualSequence) throw new Error("missing original Amber Lantern sequence");
    await button.click();
    const editor = row.locator("[data-narration-editor]");
    const panel = row.locator("[data-reselect-panel]");
    await expect.poll(async () => await panel.isVisible()).toBe(true);
    expect(await editor.getAttribute("aria-describedby")).toBe(`reselect-message-${seeded.rowId}`);
    expect(await editor.getAttribute("aria-keyshortcuts")).toContain("Alt+Shift+ArrowRight");
    for (let i = 1; i <= 6; i += 1) {
      await editor.press("Alt+Shift+ArrowRight");
      await expect.poll(async () => await panel.textContent()).toContain(`${i} ${i === 1 ? "word" : "words"} selected · Enter to review`);
    }
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    await expect.poll(async () => await row.locator("[data-reselect-highlight]").count()).toBe(6);
    await expect.poll(async () => await row.locator("[data-reselect-set]").isVisible()).toBe(false);
    await editor.press("Enter");
    await expect.poll(async () => await row.locator("[data-reselect-set]").isVisible()).toBe(true);
    await expect.poll(async () => await panel.textContent()).toContain("6 words selected");
    await row.locator("[data-reselect-set]").click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.version).toBe(original.primaryVisualSequence.version + 1);
    await expect.poll(async () => await row.locator(`[data-range-slot="${seeded.firstSlotId}"][data-range-edge="end"]`)
      .getAttribute("data-word-index")).toBe("6");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set visual range"]);
    await page.getByRole("button", { name: "Undo Set visual range" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual(original.primaryVisualSequence);
    await expect.poll(async () => await row.locator(`[data-range-slot="${seeded.firstSlotId}"][data-range-edge="end"]`)
      .getAttribute("data-word-index")).toBe("9");

    await card.focus();
    await button.click();
    await expect.poll(async () => await panel.isVisible()).toBe(true);
    await editor.press("Alt+Shift+ArrowRight");
    await editor.press("Escape");
    await expect.poll(async () => await panel.count()).toBe(0);
    await expect.poll(async () => await button.evaluate((node) => node === node.ownerDocument.activeElement)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual(original.primaryVisualSequence);
    await button.click();
    await editor.press("Enter");
    // The browser can deliver the selection change from opening Reselect after Enter.
    await editor.evaluate((node) => node.ownerDocument.dispatchEvent(new Event("selectionchange")));
    await expect.poll(async () => await panel.textContent()).toContain("Select at least one spoken word");
    await selectText(editor, original.tokens[0]!.startOffset, original.tokens[8]!.endOffset);
    await editor.press("Enter");
    await expect.poll(async () => await panel.textContent()).toContain("already the visual's range");
    expect(await row.locator(".narration-editor__actions").isVisible()).toBe(false);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    await editor.press("Escape");
    await page.close();
  }, 90_000);

  it("Reselects earlier spoken words by keyboard, reverses across the anchor, and preserves text and Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    const projectId = await createProject(page, origin, "Earlier keyboard Reselect");
    const seeded = foldedLetterRangeFixture(projectId);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const card = row.locator(`.visual-card[data-slot-id="${seeded.secondSlotId}"]`);
    const button = card.locator("[data-reselect-open='button']");
    const editor = row.locator("[data-narration-editor]");
    const panel = row.locator("[data-reselect-panel]");
    const set = row.locator("[data-reselect-set]");
    const handle = (edge: string) =>
      row.locator(`[data-range-slot="${seeded.secondSlotId}"][data-range-edge="${edge}"]`);
    await expect.poll(async () => await handle("start").getAttribute("data-word-index")).toBe("18");
    const original = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!original?.primaryVisualSequence) throw new Error("missing original sequence");
    const originalText = await editor.textContent();
    const open = async () => {
      await card.focus();
      await button.click();
      await expect.poll(async () => await panel.isVisible()).toBe(true);
    };
    const step = async (direction: "Left" | "Right", expected: number[]) => {
      await editor.press(`Alt+Shift+Arrow${direction}`);
      await expect.poll(async () => await row.locator("[data-reselect-highlight]").evaluateAll((nodes) =>
        [...new Set(nodes.map((node) => Number(node.getAttribute("data-reselect-highlight"))))])).toEqual(expected);
      expect(await editor.textContent()).toBe(originalText);
      expect(await set.isVisible()).toBe(false);
    };
    await open();
    await step("Left", [17]);
    await step("Left", [16, 17]);
    await step("Right", [17]);
    await step("Right", []);
    await step("Right", [18]);
    await step("Left", []);
    await step("Left", [17]);
    await step("Left", [16, 17]);
    await step("Left", [15, 16, 17]);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    expect(await narrationRowFromApi(page, projectId, seeded.rowId)).toEqual(original);
    await editor.press("Enter");
    await expect.poll(async () => await set.isVisible() && await set.isEnabled()).toBe(true);
    expect(await panel.textContent()).toContain("3 words selected");
    expect(await narrationRowFromApi(page, projectId, seeded.rowId)).toEqual(original);
    await set.press("Enter");
    await expect.poll(async () => await handle("start").getAttribute("data-word-index")).toBe("15");
    await expect.poll(async () => await handle("end").getAttribute("data-word-index")).toBe("18");
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.version).toBe(original.primaryVisualSequence.version + 1);
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(original.text);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Set visual range"]);
    await page.getByRole("button", { name: "Undo Set visual range" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence).toEqual(original.primaryVisualSequence);
    await expect.poll(async () => await handle("start").getAttribute("data-word-index")).toBe("18");
    await open();
    await step("Left", [17]);
    await editor.press("Escape");
    await expect.poll(async () => await panel.count()).toBe(0);
    await expect.poll(async () => await button.evaluate((node) => node === node.ownerDocument.activeElement)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence).toEqual(original.primaryVisualSequence);
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(original.text);
    await page.close();
  }, 90_000);

  it("Paper Lanterns pointer Reselect reviews words, saves changed brackets, and menu Escape restores focus", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1024, height: 768 });
    const projectId = await createProject(page, origin, "Paper Lanterns Reselect");
    const seeded = foldedLetterRangeFixture(projectId,
      "Paper lanterns were folded in the workshop one by one. Each one offered a tiny window of color to shine through. I pinned the last lantern to the board above the workbench.");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const card = row.locator(`.visual-card[data-slot-id="${seeded.firstSlotId}"]`);
    const menu = card.locator("[data-reselect-open='menu']");
    expect(await menu.getAttribute("aria-haspopup")).toBe("menu");
    await menu.click();
    await expect.poll(async () => await menu.getAttribute("aria-expanded")).toBe("true");
    await card.locator(".visual-card__menu-action").click();
    const panel = row.locator("[data-reselect-panel]");
    await expect.poll(async () => await panel.isVisible()).toBe(true);
    const editor = row.locator("[data-narration-editor]");
    await editor.press("Escape");
    await expect.poll(async () => await menu.evaluate((node) => node === node.ownerDocument.activeElement)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);

    await menu.click();
    await card.locator(".visual-card__menu-action").click();
    const original = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!original?.primaryVisualSequence) throw new Error("missing original Paper Lanterns sequence");
    // Real mouse input, not a selectionchange event injected by the test.
    const points = await editor.evaluate((node, { start, end }) => {
      const locate = (offset: number) => {
        const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        let remaining = offset;
        while (text && remaining > (text.textContent?.length ?? 0)) {
          remaining -= text.textContent?.length ?? 0;
          text = walker.nextNode();
        }
        if (!text) throw new Error("pointer word missing");
        const range = node.ownerDocument.createRange();
        range.setStart(text, remaining);
        range.collapse(true);
        const box = range.getBoundingClientRect();
        return { x: box.x, y: box.y + box.height / 2 };
      };
      return { start: locate(start), end: locate(end) };
    }, { start: original.tokens[3]!.startOffset, end: original.tokens[7]!.endOffset });
    await page.mouse.move(points.start.x, points.start.y);
    await page.mouse.down();
    await page.mouse.move(points.end.x, points.end.y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => await row.locator("[data-reselect-set]").isVisible()).toBe(true);
    await expect.poll(async () => await panel.textContent()).toContain("5 words selected");
    await expect.poll(async () => await row.locator("[data-reselect-highlight]").count()).toBe(5);
    await row.locator("[data-reselect-set]").click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.version).toBe(original.primaryVisualSequence.version + 1);
    await expect.poll(async () => await row.locator(`[data-range-slot="${seeded.firstSlotId}"][data-range-edge="start"]`)
      .getAttribute("data-word-index")).toBe("3");
    await page.reload();
    await expect.poll(async () => await row.locator(`[data-range-slot="${seeded.firstSlotId}"][data-range-edge="start"]`)
      .getAttribute("data-word-index")).toBe("3");
    await page.close();
  }, 90_000);

  it("retains pending Reselect through projection gaps and restarts a remounted preview", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Reselect transient projection and review retry");
    const seeded = foldedLetterRangeFixture(projectId);
    await saveDocumentFixture(page, projectId, seeded.document);
    await exposeVisualTestApi(page);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const card = row.locator(`.visual-card[data-slot-id="${seeded.firstSlotId}"]`);
    await card.focus();
    await card.locator("[data-reselect-open='button']").click();
    const editor = row.locator("[data-narration-editor]");
    for (let i = 0; i < 3; i += 1) await editor.press("Alt+Shift+ArrowRight");
    const panel = row.locator("[data-reselect-panel]");
    await expect.poll(async () => await panel.textContent()).toContain("3 words selected");

    // Structural edits invalidate projection and force a render before the
    // replacement projection arrives. This is not an explicit cancel.
    let releaseProjection: () => void = () => undefined;
    const projectionGate = new Promise<void>((resolve) => { releaseProjection = resolve; });
    let projectionStarted: () => void = () => undefined;
    const projectionRequested = new Promise<void>((resolve) => { projectionStarted = resolve; });
    await page.route("**/authoring/projection", async (route) => {
      projectionStarted();
      await projectionGate;
      await route.continue();
    });
    await page.evaluate(() => {
      window.__veraVisualTest!.invalidateProjection();
      window.__veraVisualTest!.renderEditor();
    });
    await projectionRequested;
    expect(await panel.count()).toBe(0);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    releaseProjection();
    await expect.poll(async () => await panel.textContent()).toContain("3 words selected");
    await expect.poll(async () => await row.locator("[data-reselect-highlight]").count()).toBe(3);

    // A second forced redraw while the first preview response is withheld
    // must restart the read-only preflight and enable Set range again.
    let releasePreview: () => void = () => undefined;
    const previewGate = new Promise<void>((resolve) => { releasePreview = resolve; });
    let previewStarted: () => void = () => undefined;
    const previewRequested = new Promise<void>((resolve) => { previewStarted = resolve; });
    let firstPreview = true;
    await page.route("**/authoring/visual-preview", async (route) => {
      if (firstPreview) { firstPreview = false; previewStarted(); await previewGate; }
      await route.continue();
    });
    await editor.press("Enter");
    await previewRequested;
    await page.evaluate(() => window.__veraVisualTest!.renderEditor());
    await expect.poll(async () => await row.locator("[data-reselect-set]").isEnabled()).toBe(true);
    releasePreview();
    expect(await panel.textContent()).toContain("3 words selected");
    await row.locator("[data-reselect-set]").click();
    await expect.poll(async () => await page.locator("#undo-history li").allTextContents()).toEqual(["Set visual range"]);
    await page.close();
  }, 90_000);

  it("exact-match Swap ranges keeps visual payload/source and trim attached to each ID", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Exact visual Swap");
    const seeded = foldedLetterRangeFixture(projectId);
    const modelRow = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
    if (modelRow?.type !== "narration") throw new Error("missing exact Swap row");
    for (const slot of modelRow.primaryVisualSequence?.slots ?? []) {
      if (slot.kind !== "content" || slot.payload.kind !== "visual") continue;
      if (slot.id === seeded.firstSlotId) {
        slot.payload.selectedSourceRange = { startFrame: 10, durationFrames: 150 };
        slot.payload.displayName = "First visual placement";
      } else if (slot.id === seeded.secondSlotId) {
        slot.payload.selectedSourceRange = { startFrame: 240, durationFrames: 75 };
        slot.payload.displayName = "Second visual placement";
      }
    }
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const card = row.locator(`.visual-card[data-slot-id="${seeded.firstSlotId}"]`);
    await card.focus();
    await card.locator("[data-reselect-open='button']").click();
    const original = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!original?.primaryVisualSequence) throw new Error("missing original Swap sequence");
    const editor = row.locator("[data-narration-editor]");
    await selectText(editor, original.tokens[18]!.startOffset, original.tokens[25]!.endOffset);
    await editor.press("Enter");
    await expect.poll(async () => await row.locator("[data-reselect-swap]").isVisible()).toBe(true);
    await expect.poll(async () => await row.locator("[data-reselect-set]").isVisible()).toBe(true);
    await row.locator("[data-reselect-swap]").click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))
      ?.primaryVisualSequence?.version).toBe(original.primaryVisualSequence.version + 1);
    const after = await narrationRowFromApi(page, projectId, seeded.rowId);
    // #577 currently exchanges payloads between the existing range slots;
    // payload identity carries its full source/trim through the exchange.
    const contentPayloads = (slots: typeof original.primaryVisualSequence.slots) => slots
      .flatMap((slot) => slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload] : [])
      .sort((a, b) => a.payloadId.localeCompare(b.payloadId));
    expect(contentPayloads(after?.primaryVisualSequence?.slots ?? []))
      .toEqual(contentPayloads(original.primaryVisualSequence.slots));
    const firstBefore = original.primaryVisualSequence.slots.find((slot) => slot.id === seeded.firstSlotId);
    const secondBefore = original.primaryVisualSequence.slots.find((slot) => slot.id === seeded.secondSlotId);
    const firstAfter = after?.primaryVisualSequence?.slots.find((slot) => slot.id === seeded.firstSlotId);
    expect(firstAfter?.kind === "content" && firstAfter.payload).toEqual(secondBefore?.kind === "content" && secondBefore.payload);
    expect(firstBefore?.kind === "content" && firstBefore.payload).not.toEqual(firstAfter?.kind === "content" && firstAfter.payload);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Swap visual ranges"]);
    await page.getByRole("button", { name: "Undo Swap visual ranges" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence)
      .toEqual(original.primaryVisualSequence);
    await page.close();
  }, 90_000);

  it("keeps punctuation and UTF-16 caret offsets editable underneath non-text brackets", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Unicode bracket narration");
    const text = "Raincoat 🧥 glows. The child found a chalk-crescent beside the workbench!";
    const seeded = editableDocumentFixture(projectId, text);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    const lastHandle = row.locator('[data-range-edge="end"]');
    await lastHandle.waitFor({ state: "visible" });
    expect(await editorText(editor)).toBe(text);
    const emojiStart = text.indexOf("🧥");
    await selectText(editor, emojiStart, emojiStart + 2);
    expect(await editor.evaluate((node) => node.ownerDocument.getSelection()?.toString())).toBe("🧥");
    await lastHandle.focus();
    await lastHandle.press("ArrowLeft");
    await lastHandle.press("Escape");
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    await placeCaret(editor, emojiStart + 2);
    await editor.press("x");
    const changed = text.slice(0, emojiStart + 2) + "x" + text.slice(emojiStart + 2);
    await waitForNarrationText(page, projectId, seeded.rowId, changed);
    expect(await editorText(editor)).toBe(changed);
    await page.close();
  }, 90_000);

  it("clears narration without deleting its row or visual, then restores both with Undo after reload", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Clear narration project");
    const initialText = "clear this narration";
    const seeded = editableDocumentFixture(projectId, initialText);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    await editor.fill("");
    await waitForNarrationText(page, projectId, seeded.rowId, "");
    await expect.poll(async () => await editorText(editor)).toBe("");
    expect(await page.locator(`[data-row-id="${seeded.rowId}"]`).count()).toBe(1);
    expect(await row.locator(".visual-card").count()).toBe(1);
    const cleared = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(cleared?.tokens).toEqual([]);
    expect(cleared?.primaryVisualSequence?.slots).toHaveLength(1);

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await waitForNarrationText(page, projectId, seeded.rowId, initialText);
    expect(await editorText(editor)).toBe(initialText);
    expect(await row.locator(".visual-card").count()).toBe(1);

    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const reloadedRow = page.locator(`[data-row-id="${seeded.rowId}"]`);
    await expect.poll(async () => await editorText(reloadedRow.locator("[data-narration-editor]"))).toBe(initialText);
    expect(await reloadedRow.locator(".visual-card").count()).toBe(1);
    await page.close();
  }, 90_000);

  it.each(["two clips", "two stills"])("keeps a cleared multi-visual row with %s editable after reload and retyping", async (pictures) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Clear multi-visual narration project");
    const initialText = "clear this multi visual narration";
    const seeded = editableDocumentFixture(projectId, initialText, true);
    const seededRow = seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (!seededRow || seededRow.type !== "narration" || !seededRow.primaryVisualSequence) {
      throw new Error("browser multi-visual fixture has no narration sequence");
    }
    const visualSlots = seededRow.primaryVisualSequence.slots.filter(
      (slot) => slot.kind === "content" && slot.payload.kind === "visual",
    );
    if (visualSlots.length !== 2 || visualSlots.some((slot) => slot.kind !== "content" || slot.payload.kind !== "visual")) {
      throw new Error("browser multi-visual fixture did not create two visual slots");
    }
    visualSlots.forEach((slot, index) => {
      if (slot.kind !== "content" || slot.payload.kind !== "visual") return;
      if (pictures === "two stills") {
        slot.payload.pictureKind = "image";
        slot.payload.audioPolicy = "mute";
        slot.payload.sourceUsage = null;
        delete slot.payload.selectedSourceRange;
      } else {
        const startFrame = index * 25;
        slot.payload.selectedSourceRange = { startFrame, durationFrames: 25 };
        slot.payload.sourceUsage = { sourceInFrame: startFrame };
      }
    });
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    await editor.waitFor({ state: "visible" });
    const initial = await narrationRowFromApi(page, projectId, seeded.rowId);
    if (!initial?.primaryVisualSequence) throw new Error("saved multi-visual fixture did not load");
    const initialVisualIds = initial.primaryVisualSequence.slots.flatMap((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload.payloadId] : []);
    expect(initialVisualIds).toHaveLength(2);

    const rowFromDocument = async () => {
      const response = await appRequest(page, `/authoring/projects/${projectId}/document`);
      if (response.status !== 200) return null;
      return (response.body as SavedDocument).document.activeDraft.blocks.find((block) => block.id === seeded.rowId) ?? null;
    };
    const visualOnlyIds = (block: ScriptDocumentV2["activeDraft"]["blocks"][number]) =>
      block.type === "visual_only"
        ? [block.payload.payloadId, ...(block.additionalVisuals ?? []).map((visual) => visual.payload.payloadId)]
        : [];

    await editor.fill("");
    await expect.poll(async () => (await rowFromDocument())?.type ?? null).toBe("visual_only");
    const cleared = await rowFromDocument();
    if (!cleared || cleared.type !== "visual_only") throw new Error("cleared narration did not become a visual-only row");
    expect(cleared.clearedNarration).toBeTruthy();
    expect(visualOnlyIds(cleared)).toEqual(initialVisualIds);
    expect(await row.locator(".visual-card").count()).toBe(2);
    const holds = row.locator(".visual-card__hold-input");
    if (pictures === "two stills") {
      expect([cleared, ...(cleared.additionalVisuals ?? [])].map((item) => item.visualOnlyTiming.durationOverrideMs))
        .toEqual([4000, 4000]);
      expect(await holds.first().inputValue()).toBe("4.0");
      await holds.nth(1).fill("6");
      await holds.nth(1).press("Enter");
      await expect.poll(async () => {
        const current = await rowFromDocument();
        return current?.type === "visual_only" ? current.additionalVisuals?.[0]?.visualOnlyTiming.durationOverrideMs : null;
      }).toBe(6000);
      await page.reload();
      expect(await holds.nth(1).inputValue()).toBe("6.0");
      // Restore the default before checking that the row can take narration again.
      await holds.nth(1).fill("4");
      await holds.nth(1).press("Enter");
      await expect.poll(async () => {
        const current = await rowFromDocument();
        return current?.type === "visual_only" ? current.additionalVisuals?.[0]?.visualOnlyTiming.durationOverrideMs : null;
      }).toBe(4000);
    } else {
      expect(await holds.count()).toBe(0);
    }

    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const reloadedRow = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const reloadedEditor = reloadedRow.locator("[data-narration-editor]");
    await expect.poll(async () => await editorText(reloadedEditor)).toBe("");
    expect(await reloadedRow.locator(".visual-card").count()).toBe(2);
    const reloaded = await rowFromDocument();
    if (!reloaded || reloaded.type !== "visual_only") throw new Error("cleared row did not survive reload");
    expect(reloaded.clearedNarration).toBeTruthy();
    expect(visualOnlyIds(reloaded)).toEqual(initialVisualIds);

    const retypedText = "retyped after clear";
    await reloadedEditor.fill(retypedText);
    await waitForNarrationText(page, projectId, seeded.rowId, retypedText);
    const retyped = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(retyped?.text).toBe(retypedText);
    const retypedVisualIds = [...(retyped?.primaryVisualSequence?.slots.flatMap((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload.payloadId] : []) ?? []),
    ...(retyped?.unattachedVisuals ?? []).map((visual) => visual.payload.payloadId)];
    expect(retypedVisualIds).toEqual(initialVisualIds);
    await reloadedEditor.blur();
    await expect.poll(async () => await reloadedRow.locator(".visual-card").count()).toBe(3);
    await page.close();
  }, 90_000);

  it("keeps a refused narration draft visible, then recovers after explicit discard", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Narration refusal recovery project");
    const initialText = "keep the original narration";
    const seeded = editableDocumentFixture(projectId, initialText);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    let commandRequests = 0;
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      commandRequests += 1;
      if (commandRequests === 1) {
        return await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: false,
            diagnostics: [{ code: "TEST_REFUSAL", message: "The test narration edit was refused." }],
          }),
        });
      }
      return await route.continue();
    });

    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    const refusedText = "this draft must remain visible";
    await editor.fill(refusedText);
    await expect.poll(async () => await page.locator("#save-status").textContent()).toContain("The test narration edit was refused.");
    const discard = page.getByRole("button", { name: "Discard unsaved text" });
    await discard.waitFor({ state: "visible" });
    await expect.poll(async () => await discard.isEnabled()).toBe(true);
    expect(await editorText(editor)).toBe(refusedText);
    expect(commandRequests).toBe(1);

    page.once("dialog", async (dialog) => await dialog.accept());
    await discard.click();
    await discard.waitFor({ state: "hidden" });
    await expect.poll(async () => await editorText(editor)).toBe(initialText);
    await expect.poll(async () => await page.locator("#save-status").textContent()).toBe("Saved");

    const recoveredText = "editing works after discard";
    await editor.fill(recoveredText);
    await waitForNarrationText(page, projectId, seeded.rowId, recoveredText);
    expect(await editorText(editor)).toBe(recoveredText);
    expect(commandRequests).toBe(2);
    await page.close();
  }, 90_000);

  it("moves focus to the row's preview card when Escape leaves an edited narration cell", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Narration Escape focus project");
    const seeded = editableDocumentFixture(projectId, "focus starts here");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    const preview = row.locator(".visual-card").first();
    await editor.fill("edited before Escape");
    await waitForNarrationText(page, projectId, seeded.rowId, "edited before Escape");
    await editor.focus();
    await editor.press("Escape");
    await expect.poll(async () => await page.evaluate(() => document.activeElement?.matches(".visual-card") ?? false)).toBe(true);
    expect(await preview.evaluate((element) => document.activeElement === element)).toBe(true);
    await page.close();
  }, 90_000);

  it("does not expose editable rows before their initial visual projection arrives", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Initial projection race project");
    const seeded = editableDocumentFixture(projectId, "select before projection");
    await saveDocumentFixture(page, projectId, seeded.document);

    let releaseProjection!: () => void;
    let projectionRequested!: () => void;
    const holdProjection = new Promise<void>((resolve) => { releaseProjection = resolve; });
    const reachedProjection = new Promise<void>((resolve) => { projectionRequested = resolve; });
    await page.route("**/authoring/projection", async (route) => {
      projectionRequested();
      await holdProjection;
      await route.continue();
    });
    try {
      await page.goto(`${origin}/classic?project=${projectId}`);
      await reachedProjection;
      expect(await page.locator("#script-rows").isVisible()).toBe(false);
    } finally {
      releaseProjection();
    }
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.waitFor({ state: "visible" });
    expect(await editor.textContent()).toBe("select before projection");
    await page.close();
  }, 90_000);

  it("hides a stale stage-direction toolbar when the narration selection collapses", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Collapsed narration selection project");
    const seeded = editableDocumentFixture(projectId, "select this passage");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.waitFor({ state: "visible" });
    const stageButton = page.getByRole("button", { name: /^Make stage direction\b/u });
    await editor.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
      element.ownerDocument.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    await stageButton.waitFor({ state: "visible" });

    await editor.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      selection?.collapse(element, 0);
      element.ownerDocument.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    await stageButton.waitFor({ state: "hidden" });
    await page.close();
  }, 90_000);

  it("keeps a stale tab's narration draft visible when another tab saves first", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const firstPage = await context.newPage();
    const stalePage = await context.newPage();
    const projectId = await createProject(firstPage, origin, "Narration conflict project");
    const seeded = editableDocumentFixture(projectId, "shared starting narration");
    await saveDocumentFixture(firstPage, projectId, seeded.document);
    const projectUrl = `${origin}/classic?project=${projectId}`;
    await firstPage.goto(projectUrl);
    await firstPage.locator("#script-rows").waitFor({ state: "visible" });
    await stalePage.goto(projectUrl);
    await stalePage.locator("#script-rows").waitFor({ state: "visible" });

    const firstEditor = firstPage.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    const staleEditor = stalePage.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await firstEditor.waitFor({ state: "visible" });
    await staleEditor.waitFor({ state: "visible" });
    const savedText = "saved by the first tab";
    await firstEditor.fill(savedText);
    await waitForNarrationText(firstPage, projectId, seeded.rowId, savedText);

    const staleText = "kept in the stale tab";
    await staleEditor.fill(staleText);
    await expect.poll(async () => await stalePage.locator("#save-status").textContent())
      .toBe("A newer script was saved elsewhere. Your unsaved changes are still here.");
    expect(await editorText(staleEditor)).toBe(staleText);
    expect(await stalePage.locator("#conflict-open-saved").isVisible()).toBe(true);
    await waitForNarrationText(firstPage, projectId, seeded.rowId, savedText);
    await firstPage.close();
    await stalePage.close();
  }, 90_000);

  it("refuses a stale cross-row save without losing the second tab's narration draft", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const firstPage = await context.newPage();
    const stalePage = await context.newPage();
    const projectId = await createProject(firstPage, origin, "Cross-row conflict project");
    const seeded = multiNarrationDocumentFixture(projectId, ["first row starts here", "second row starts here"]);
    await saveDocumentFixture(firstPage, projectId, seeded.document);
    const projectUrl = `${origin}/classic?project=${projectId}`;
    await firstPage.goto(projectUrl);
    await firstPage.locator("#script-rows").waitFor({ state: "visible" });
    await stalePage.goto(projectUrl);
    await stalePage.locator("#script-rows").waitFor({ state: "visible" });

    const firstEditor = firstPage.locator(`[data-row-id="${seeded.rowIds[0]}"] [data-narration-editor]`);
    const staleEditor = stalePage.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    await firstEditor.waitFor({ state: "visible" });
    await staleEditor.waitFor({ state: "visible" });
    const firstText = "first tab saved row one";
    await firstEditor.fill(firstText);
    await waitForNarrationText(firstPage, projectId, seeded.rowIds[0]!, firstText);

    const staleText = "stale tab kept row two";
    await staleEditor.fill(staleText);
    await expect.poll(async () => await stalePage.locator("#save-status").textContent())
      .toBe("A newer script was saved elsewhere. Your unsaved changes are still here.");
    expect(await editorText(staleEditor)).toBe(staleText);
    const persistedRows = await narrationRowsFromApi(firstPage, projectId);
    expect(persistedRows.map((row) => row.text)).toEqual([firstText, "second row starts here"]);
    await firstPage.close();
    await stalePage.close();
  }, 90_000);

  it("serializes cross-row edits while the first command is held, then undoes only the latest edit", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Held command project");
    const initialTexts = ["row A starts here", "row B starts here"] as const;
    const seeded = multiNarrationDocumentFixture(projectId, initialTexts);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const firstEditor = page.locator(`[data-row-id="${seeded.rowIds[0]}"] [data-narration-editor]`);
    const secondEditor = page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    await firstEditor.waitFor({ state: "visible" });
    await secondEditor.waitFor({ state: "visible" });

    let commandCount = 0;
    let firstCommandStartedResolve: () => void = () => {};
    const firstCommandStarted = new Promise<void>((resolve) => { firstCommandStartedResolve = resolve; });
    let releaseFirstCommand: () => void = () => {};
    const firstCommandReleased = new Promise<void>((resolve) => { releaseFirstCommand = resolve; });
    await page.route("**/authoring/command", async (route) => {
      if (route.request().method() !== "POST") return await route.continue();
      commandCount += 1;
      if (commandCount === 1) {
        firstCommandStartedResolve();
        await firstCommandReleased;
      }
      await route.continue();
    });

    const firstText = "row A saved first";
    const secondText = "row B queued second";
    await firstEditor.fill(firstText);
    await firstCommandStarted;
    expect(commandCount).toBe(1);
    await secondEditor.fill(secondText);
    // The second edit is queued behind the held command, not applied to the
    // stale pre-command document or silently dropped while the first is open.
    await page.waitForTimeout(25);
    expect(commandCount).toBe(1);

    releaseFirstCommand();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      firstText, secondText,
    ]);
    expect(await editorText(firstEditor)).toBe(firstText);
    expect(await editorText(secondEditor)).toBe(secondText);

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual([
      firstText, initialTexts[1],
    ]);
    await page.close();
  }, 90_000);

  it("commits rapid sequential keystrokes and waits for IME composition to end", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Rapid narration project");
    const seeded = editableDocumentFixture(projectId, "rapid");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const row = page.locator(`[data-row-id="${seeded.rowId}"]`);
    let editor = row.locator("[data-narration-editor]");
    await editor.waitFor({ state: "visible" });
    await editor.click();
    await editor.press("End");
    await page.keyboard.type(" fast input", { delay: 0 });
    const rapidText = "rapid fast input";
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text ?? null,
      { timeout: 10_000 }).toBe(rapidText);

    editor = row.locator("[data-narration-editor]");
    await editor.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      element.textContent = `${element.textContent ?? ""} 東京`;
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertCompositionText", data: " 東京", isComposing: true,
      }));
    });
    await page.waitForTimeout(50);
    expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(rapidText);

    await editor.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: " 東京" }));
    });
    await waitForNarrationText(page, projectId, seeded.rowId, `${rapidText} 東京`);
    await page.close();
  }, 90_000);

  it("replaces one emoji with another through IME without splitting its surrogate pair", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Emoji composition project");
    const initialText = "say 😀 now";
    const seeded = editableDocumentFixture(projectId, initialText);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.waitFor({ state: "visible" });
    await editor.evaluate((element) => {
      const document = element.ownerDocument;
      const before = element.textContent ?? "";
      const oldEmoji = "😀";
      const start = before.indexOf(oldEmoji);
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let textNode = walker.nextNode();
      let cursor = 0;
      while (textNode && (start < cursor || start + oldEmoji.length > cursor + (textNode.textContent?.length ?? 0))) {
        cursor += textNode.textContent?.length ?? 0;
        textNode = walker.nextNode();
      }
      if (!textNode || start < 0) throw new Error("emoji fixture text was not rendered");
      const selection = document.getSelection();
      const range = document.createRange();
      range.setStart(textNode, start - cursor);
      range.setEnd(textNode, start - cursor + oldEmoji.length);
      selection?.removeAllRanges();
      selection?.addRange(range);
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      element.textContent = before.replace(oldEmoji, "😃");
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertCompositionText", data: "😃", isComposing: true,
      }));
      element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "😃" }));
    });
    await waitForNarrationText(page, projectId, seeded.rowId, "say 😃 now");
    const saved = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(saved?.tokens.map((token) => token.value)).toEqual(["say", "😃", "now"]);
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#764 creates, cancels, reloads, removes and undoes Research Music at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Saved music cue project");
        const seeded = multiNarrationDocumentFixture(projectId, ["First music row", "Second music row"]);
        const visualOnly = seeded.document.activeDraft.blocks.find((block) => block.type === "visual_only")!;
        const unrelated = { id: randomUUID(), startRowId: seeded.rowIds[0]!, endRowId: seeded.rowIds[0]!,
          source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
            contentHash: `sha256:${"a".repeat(64)}` }, settings: { gainDb: -12 } };
        seeded.document.rowAudioSpans = [unrelated];
        await saveDocumentFixture(page, projectId, seeded.document);
        const wav = Buffer.alloc(44 + 5 * 48_000 * 2);
        wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
        wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
        wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
        const selection = { researchProjectId: loggedClip.projectId, sourceId: researchId(711089),
          itemId: researchId(711090), itemVersion: 3, sourceVersion: 2, title: "Harbor score",
          startMs: 1000, endMs: 4000, playbackHash: "sha256:" + createHash("sha256").update(wav).digest("hex") };
        musicFixture = { selection, wav, stale: false };
        researchMedia = { projectId, mediaRoot: await realpath(directory),
          python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python"), cwd: REPOSITORY_ROOT };
        await restartHostAndDatabase();
        const path = `/authoring/projects/${projectId}/document`;
        const read = async () => {
          const response = await appRequest(page, path);
          expect(response.status).toBe(200);
          return response.body as SavedDocument;
        };
        const before = await read();
        await page.goto(`${origin}/classic?project=${projectId}`);
        let puts = 0;
        page.on("request", (request) => {
          if (request.method() === "PUT" && request.url().endsWith(path)) puts++;
        });
        const open = async (id: string) => {
          const row = page.locator(`[data-row-id="${id}"].script-row`);
          const trigger = row.locator("[data-row-action-trigger]");
          await trigger.focus();
          await trigger.press("Enter");
          await row.getByRole("menuitem", { name: "Add audio bed starting in this row" }).click();
          const dialog = page.getByRole("dialog", { name: /Add audio bed at the start of/u });
          await dialog.waitFor();
          await dialog.getByRole("button", { name: /Harbor score/u }).waitFor();
          expect(await dialog.textContent()).toContain("File preview · 1–4 s · Relink original required");
          return { dialog, trigger };
        };
        for (const [id, escape] of [[seeded.rowIds[1]!, false], [visualOnly.id, true]] as const) {
          const { dialog, trigger } = await open(id);
          const cancel = dialog.getByRole("button", { name: "Cancel" });
          expect(await cancel.evaluate((node) => node === document.activeElement)).toBe(true);
          if (escape) await cancel.press("Escape");
          else await cancel.click();
          await dialog.waitFor({ state: "detached" });
          expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);
        }
        expect(await read()).toEqual(before);
        expect(puts).toBe(0);
        expect(await page.locator("#undo").isDisabled()).toBe(true);
        const stale = await appRequest(page, "/authoring/command", "POST", {
          document: before.document, expectedRowEditRevision: before.document.rowEditRevision ?? 0,
          command: { kind: "create_row_audio_span", cueId: randomUUID(), rowId: visualOnly.id,
            expectedRowVersion: visualOnly.version + 1, selection },
        });
        expect(stale.status).toBe(409);
        expect(await read()).toEqual(before);
        const face = (id: string) => page.locator(`[data-music-cue-id="${id}"]`);
        for (const rowId of [seeded.rowIds[1]!, visualOnly.id]) {
          const head = await read();
          const { dialog } = await open(rowId);
          await dialog.getByRole("button", { name: /Harbor score/u }).click();
          await expect.poll(async () => (await read()).revision, { timeout: 20_000 }).toBe(head.revision + 1);
          const created = await read();
          const spans = created.document.rowAudioSpans!;
          expect(spans).toHaveLength(2);
          expect(spans[0]).toEqual(unrelated);
          const added = spans[1]!;
          expect(added).toMatchObject({ startRowId: rowId, endRowId: rowId, settings: { gainDb: -12 },
            source: { researchSelection: selection } });
          expect(created.document.activeDraft).toEqual(before.document.activeDraft);
          await face(added.id).waitFor();
          expect(await face(added.id).textContent()).toContain("Harbor score");
          await page.getByRole("button", { name: "Undo Add audio bed", exact: true }).click();
          await expect.poll(async () => (await read()).revision).toBe(head.revision + 2);
          expect((await read()).document.rowAudioSpans).toEqual([unrelated]);
          const again = await open(rowId);
          await again.dialog.getByRole("button", { name: /Harbor score/u }).click();
          await expect.poll(async () => (await read()).revision, { timeout: 20_000 }).toBe(head.revision + 3);
          const retained = (await read()).document.rowAudioSpans![1]!;
          await page.reload();
          await face(retained.id).waitFor();
          expect((await read()).document.rowAudioSpans![1]).toEqual(retained);
          await face(retained.id).getByRole("button", { name: "Remove audio bed" }).click();
          await expect.poll(async () => (await read()).revision).toBe(head.revision + 4);
          expect((await read()).document.rowAudioSpans).toEqual([unrelated]);
          await page.getByRole("button", { name: "Undo Remove audio bed", exact: true }).click();
          await expect.poll(async () => (await read()).revision).toBe(head.revision + 5);
          expect((await read()).document.rowAudioSpans).toEqual([unrelated, retained]);
          await face(retained.id).getByRole("button", { name: "Remove audio bed" }).click();
          await expect.poll(async () => (await read()).revision).toBe(head.revision + 6);
          await page.reload();
          await face(unrelated.id).waitFor();
          expect(await face(retained.id).count()).toBe(0);
        }
        expect(puts).toBe(12);
        const final = await read();
        expect(final.document.rowAudioSpans).toEqual([unrelated]);
        expect(final.document.activeDraft).toEqual(before.document.activeDraft);
        const { dialog } = await open(visualOnly.id);
        musicFixture.stale = true;
        await dialog.getByRole("button", { name: /Harbor score/u }).click();
        await expect.poll(() => page.locator("body").textContent()).toContain("The saved audio selection changed");
        expect(await read()).toEqual(final);
        expect(puts).toBe(12);
        musicFixture.stale = false;
        for (const [title, gainDb] of [["Unsorted audio", -12], ["Quiet harbor", -18]] as const) {
          const head = await read();
          const picker = (await open(visualOnly.id)).dialog;
          expect(await picker.textContent()).toContain("Choose saved audio.");
          await picker.getByRole("button", { name: new RegExp(title, "u") }).click();
          await expect.poll(async () => (await read()).revision, { timeout: 20_000 }).toBe(head.revision + 1);
          expect((await read()).document.rowAudioSpans?.at(-1)).toMatchObject({
            startRowId: visualOnly.id, endRowId: visualOnly.id, settings: { gainDb },
            source: { researchSelection: { title } },
          });
        }
        expect((await read()).document.rowAudioSpans).toHaveLength(3);
      } finally {
        musicFixture = undefined;
        researchMedia = undefined;
        await restartHostAndDatabase();
        await page.close();
      }
    }, 120_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#766 music settings commit once per gesture, refuse invalid edits and survive reload at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Music settings project");
        const { document, dependencies } = JSON.parse(readFileSync(VISUAL_ONLY_FIXTURE, "utf8")) as {
          document: ScriptDocumentV2; dependencies: CompilerDependenciesV2;
        };
        const row = document.activeDraft.blocks[0];
        if (row?.type !== "visual_only") throw new Error("Missing visual-only fixture");
        row.visualOnlyTiming.durationOverrideMs = 4000;
        await saveDocumentFixture(page, projectId, document);
        const path = `/authoring/projects/${projectId}/document`;
        const read = async () => {
          const response = await appRequest(page, path);
          expect(response.status).toBe(200);
          return response.body as SavedDocument;
        };
        const before = await read();
        const mediaRoot = await realpath(await mkdtemp(join(directory, "music-settings-")));
        const preparedInputs = join(mediaRoot, "prepared");
        await mkdir(preparedInputs);
        dependencies.document = { ...dependencies.document, projectId, documentId: before.document.id };
        await writeFile(join(preparedInputs, "script.json"), JSON.stringify(before.document));
        await writeFile(join(preparedInputs, "compiler-dependencies.json"), JSON.stringify(dependencies));
        await writeFile(join(preparedInputs, "media-paths.json"), "{}");
        const wav = Buffer.alloc(44 + 8 * 48_000 * 2);
        wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
        wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
        wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
        musicFixture = { selection: { researchProjectId: loggedClip.projectId, sourceId: researchId(711089),
          itemId: researchId(711090), itemVersion: 3, sourceVersion: 2, title: "Harbor score",
          startMs: 1000, endMs: 7000, playbackHash: "sha256:" + createHash("sha256").update(wav).digest("hex") },
          wav, stale: false };
        researchMedia = { projectId, mediaRoot, preparedInputs, cwd: REPOSITORY_ROOT,
          python: process.env.VERA_PROOF_PYTHON ?? join(REPOSITORY_ROOT, ".venv", "bin", "python") };
        await restartHostAndDatabase();
        await page.goto(`${origin}/classic?project=${projectId}`);
        let puts = 0;
        page.on("request", (request) => {
          if (request.method() === "PUT" && request.url().endsWith(path)) puts++;
        });
        const add = async () => {
          const head = await read();
          const scriptRow = page.locator(`[data-row-id="${row.id}"].script-row`);
          const trigger = scriptRow.locator("[data-row-action-trigger]");
          // The row trigger only accepts pointer events while its row is hovered
          // or focused. Use the same accessible keyboard path as #764.
          await trigger.focus();
          await trigger.press("Enter");
          await scriptRow.getByRole("menuitem", { name: "Add audio bed starting in this row" }).click();
          await page.getByRole("dialog", { name: /Add audio bed at the start of/u })
            .getByRole("button", { name: /Harbor score/u }).click();
          await expect.poll(async () => (await read()).revision, { timeout: 20_000 }).toBe(head.revision + 1);
          const cue = (await read()).document.rowAudioSpans?.[0];
          if (!cue) throw new Error("Missing created cue");
          await page.locator(`[data-music-cue-id="${cue.id}"]`).getByRole("button", { name: "Edit sound" }).click();
          return cue;
        };
        const panel = page.getByRole("group", { name: "Sound 1 settings" });
        const trim = panel.getByRole("spinbutton", { name: "Source trim (frames)" });
        const fade = panel.getByRole("spinbutton", { name: "Fade out (ms)" });
        const trimSlider = panel.getByRole("slider", { name: "Source trim slider (frames)" });
        const fadeSlider = panel.getByRole("slider", { name: "Fade out slider (ms)" });
        const waitValue = async (control: Locator, expected: number) => {
          await expect.poll(() => control.inputValue(), { timeout: 20_000 }).toBe(String(expected));
          await expect.poll(() => control.isEnabled()).toBe(true);
        };
        const waitSave = async (revision: number) => {
          await expect.poll(async () => (await read()).revision, { timeout: 20_000 }).toBe(revision);
          await expect.poll(() => page.locator("#save-status").textContent()).toBe("Saved");
          return read();
        };
        const set = async (control: Locator, value: number) => {
          await control.fill(String(value));
          await control.press("Enter");
        };
        const undo = async (label: string) => {
          const head = await read();
          await page.getByRole("button", { name: `Undo ${label}`, exact: true }).click();
          return waitSave(head.revision + 1);
        };
        const cue = await add();
        await waitValue(trim, 0);
        await waitValue(fade, 240); // six default frames at the fixture's exact 25 fps
        expect(await panel.textContent()).toContain("Default fade (6 frames)");
        await trimSlider.scrollIntoViewIfNeeded();
        const box = await trimSlider.boundingBox();
        if (!box) throw new Error("Trim slider is not visible");
        const middle = box.y + box.height / 2;
        await page.mouse.move(box.x + box.width * 0.08, middle);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.15, middle, { steps: 5 });
        await page.mouse.move(box.x + box.width * 0.24, middle, { steps: 5 });
        const selectedTrim = Number(await trim.inputValue());
        expect(selectedTrim).toBeGreaterThan(0);
        expect(selectedTrim).toBeLessThanOrEqual(50);
        expect(puts).toBe(1);
        await page.mouse.up();
        const trimmed = await waitSave(before.revision + 2);
        expect(puts).toBe(2);
        expect(trimmed.document.rowAudioSpans?.[0]?.timing).toEqual({
          sourceInFrame: selectedTrim, timelineIn: { kind: "row_edge", blockId: row.id, edge: "start" },
          timelineOut: { kind: "row_edge", blockId: row.id, edge: "end" },
        });
        await waitValue(trim, selectedTrim);
        await fadeSlider.focus();
        await page.keyboard.down("ArrowRight");
        await page.keyboard.down("ArrowRight");
        await page.keyboard.down("ArrowRight");
        expect(puts).toBe(2);
        const selectedFade = Number(await fade.inputValue());
        expect(selectedFade).toBeGreaterThan(240);
        await page.keyboard.up("ArrowRight");
        const keyboardFade = await waitSave(before.revision + 3);
        expect(keyboardFade.document.rowAudioSpans?.[0]?.settings.fadeOutMs).toBe(selectedFade);
        expect(puts).toBe(3);
        expect((await undo("Change fade of M1")).document.rowAudioSpans).toEqual(trimmed.document.rowAudioSpans);
        await waitValue(fade, 240);
        await fadeSlider.focus();
        await page.keyboard.down("ArrowRight");
        await page.keyboard.press("Escape");
        await page.keyboard.up("ArrowRight");
        expect(await fade.inputValue()).toBe("240");
        expect((await read()).revision).toBe(before.revision + 4);
        await set(fade, 500);
        const half = await waitSave(before.revision + 5);
        expect(half.document.rowAudioSpans?.[0]?.settings.fadeOutMs).toBe(500);
        expect((await undo("Change fade of M1")).document.rowAudioSpans).toEqual(trimmed.document.rowAudioSpans);
        await waitValue(fade, 240);
        await set(fade, 3000);
        const accepted = await waitSave(before.revision + 7);
        expect(accepted.document.rowAudioSpans?.[0]?.settings.fadeOutMs).toBe(3000);
        expect(accepted.document.rowAudioSpans?.[0]?.timing).toEqual(trimmed.document.rowAudioSpans?.[0]?.timing);
        expect(accepted.document.activeDraft).toEqual(before.document.activeDraft);
        await waitValue(fade, 3000);
        await set(fade, 4001);
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("longer than the cue");
        await waitValue(fade, 3000);
        await set(trim, 150);
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("outside the source");
        await waitValue(trim, selectedTrim);
        expect(await read()).toEqual(accepted);
        expect(puts).toBe(7);
        expect((await undo("Change fade of M1")).document.rowAudioSpans).toEqual(trimmed.document.rowAudioSpans);
        await waitValue(fade, 240);
        expect((await undo("Change source trim of M1")).document.rowAudioSpans).toEqual([cue]);
        await waitValue(trim, 0);
        expect((await undo("Add audio bed")).document.rowAudioSpans ?? []).toEqual([]);
        expect(await page.locator("#undo").isDisabled()).toBe(true);
        const recreated = await add();
        await waitValue(trim, 0);
        await set(trim, 25);
        await waitSave(before.revision + 12);
        await waitValue(trim, 25);
        await set(fade, 3000);
        const retained = await waitSave(before.revision + 13);
        await page.reload();
        await page.locator(`[data-music-cue-id="${recreated.id}"]`).getByRole("button", { name: "Edit sound" }).click();
        await waitValue(trim, 25);
        await waitValue(fade, 3000);
        expect(await read()).toEqual(retained);
        expect(puts).toBe(13);
        const revision = retained.document.rowEditRevision ?? 0;
        const command = { kind: "set_music_cue_fade_out", cueId: recreated.id, expectedRevision: revision, fadeOutMs: 500 };
        const injected = await appRequest(page, "/authoring/command", "POST", {
          document: retained.document, expectedRowEditRevision: revision,
          command: { ...command, sourceFrames: 999999 },
        });
        expect(injected.status).toBe(400);
        const stale = await appRequest(page, "/authoring/command", "POST", {
          document: retained.document, expectedRowEditRevision: revision, command: { ...command, expectedRevision: revision + 1 },
        });
        expect(stale.status).toBe(409);
        // Corrupt only the generated test artifact. A cached panel projection must
        // never authorize a later edit when the exact pinned WAV has changed.
        await writeFile(join(mediaRoot, "Research Music", projectId, `${recreated.source.artifactId}.wav`), "changed");
        await set(fade, 500);
        await expect.poll(() => page.locator("#save-status").textContent()).toContain("Current verified source and timeline timing are required");
        await waitValue(fade, 3000);
        expect(await read()).toEqual(retained);
        expect(puts).toBe(13);
      } finally {
        musicFixture = undefined;
        researchMedia = undefined;
        await restartHostAndDatabase();
        await page.close();
      }
    }, 180_000);

  // The generated source/timing facts are supplied through the real host
  // configuration, never through the command payload or a browser mock.
  async function installTransitionEvidence(saved: SavedDocument) {
    const mediaRoot = await realpath(await mkdtemp(join(directory, "transition-evidence-")));
    const evidencePath = join(mediaRoot, "compiler-dependencies.json");
    const refresh = async (head: SavedDocument) =>
      await writeFile(evidencePath, JSON.stringify(transitionEvidenceFixture(head.document, head.revision)));
    await refresh(saved);
    researchMedia = { projectId: saved.document.projectId, mediaRoot, preparedInputs: mediaRoot,
      cwd: REPOSITORY_ROOT, python: "unused" };
    await restartHostAndDatabase();
    return refresh;
  }

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#1853 rebuilt divider restores row and transition actions at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const projectId = await createProject(page, origin, "Rebuilt divider fixture");
      const seeded = multiNarrationDocumentFixture(projectId,
        ["First clip", "Second clip", "Third clip", "Fourth clip", "Fifth clip"]);
      prepareTransitionFixture(seeded.document);
      await saveDocumentFixture(page, projectId, seeded.document);
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => {
        const response = await appRequest(page, path);
        expect(response.status).toBe(200);
        return response.body as SavedDocument;
      };
      const before = await read();
      try {
        const refresh = await installTransitionEvidence(before);
        let puts = 0;
        page.on("request", request => {
          if (request.method() === "PUT" && new URL(request.url()).pathname === path) puts++;
        });
        const frame = page.locator("#next-frame");
        const ready = async () => {
          await expect.poll(() => frame.getAttribute("data-state")).toBe("ready");
        };
        const waitRevision = async (revision: number) => {
          await expect.poll(async () => (await read()).revision).toBe(revision);
          await expect.poll(() => frame.getAttribute("data-revision")).toBe(String(revision));
          await expect.poll(() => frame.getAttribute("data-save")).toBe("saved");
          return read();
        };
        const divider = (index: number) => page.locator(
          `[data-z20-gap-from="${seeded.rowIds[index]}"][data-z20-gap-to="${seeded.rowIds[index + 1]}"]`);
        const chosen = divider(0);
        const addRow = chosen.getByRole("button", { name: "Add row", exact: true });
        const addTransition = chosen.getByRole("button", { name: /^Add transition between /u });
        const remove = chosen.getByRole("button", { name: /^Remove transition /u });
        const other = divider(2).getByRole("button", { name: /^Add transition between /u });
        const geometry = () => page.locator("#z20-script > [data-rowband]").evaluateAll(rows =>
          rows.map(row => ({ id: row.getAttribute("data-rowband"), top: (row as HTMLElement).offsetTop,
            height: row.getBoundingClientRect().height })));
        const opacity = (button: Locator) => button.evaluate(node => getComputedStyle(node).opacity);
        const focused = (button: Locator) => expect.poll(() =>
          button.evaluate(node => node === document.activeElement)).toBe(true);
        const undo = () => page.keyboard.press("Control+z");
        const redo = () => page.keyboard.press("Control+Shift+z");
        await page.goto(`${origin}/next/?project=${projectId}`);
        await ready();
        await addRow.waitFor({ state: "attached" });
        expect(await chosen.count()).toBe(1);
        expect(await other.count()).toBe(1);
        const resting = await geometry();
        await page.mouse.move(0, 0);
        expect(await opacity(addRow)).toBe("0");
        await addRow.hover();
        await expect.poll(() => opacity(addRow)).toBe("1");
        await expect.poll(() => opacity(addTransition)).toBe("1");
        expect(await geometry()).toEqual(resting);
        await addRow.click();
        const inserted = await waitRevision(before.revision + 1);
        const oldIds = before.document.activeDraft.blocks.map(block => block.id);
        const newBlocks = inserted.document.activeDraft.blocks;
        const index = oldIds.indexOf(seeded.rowIds[1]!);
        const blank = newBlocks[index]!;
        expect(blank).toMatchObject({ type: "narration", text: "", tokens: [] });
        expect(oldIds).not.toContain(blank.id);
        expect(newBlocks.map(block => block.id)).toEqual([...oldIds.slice(0, index), blank.id, ...oldIds.slice(index)]);
        const newProse = page.locator(`[data-prose="${blank.id}"]`);
        await newProse.waitFor();
        await focused(newProse);
        expect(await newProse.evaluate(node => (node as HTMLElement).isContentEditable)).toBe(true);
        expect(puts).toBe(1);
        expect(await page.locator(`[data-z20-gap-from="${seeded.rowIds[0]}"][data-z20-gap-to="${blank.id}"] [data-z20-gap-action="add-transition"]`).count()).toBe(0);
        await undo();
        const restored = await waitRevision(before.revision + 2);
        expect(restored.document.activeDraft).toEqual(before.document.activeDraft);
        await focused(addRow);
        expect(puts).toBe(2);
        await redo();
        expect((await waitRevision(before.revision + 3)).document.activeDraft).toEqual(inserted.document.activeDraft);
        await focused(newProse);
        await undo();
        const transitionBasis = await waitRevision(before.revision + 4);
        expect(transitionBasis.document.activeDraft).toEqual(before.document.activeDraft);
        await refresh(transitionBasis);
        await focused(addRow);
        // Actual keyboard traversal within the same shared hover surface: Add row, its ▾ (#1854), Add transition.
        await page.keyboard.press("Tab");
        await focused(chosen.getByRole("button", { name: "More ways to add here: Add section", exact: true }));
        await page.keyboard.press("Tab");
        await focused(addTransition);
        expect(await opacity(addTransition)).toBe("1");
        expect(await addTransition.evaluate(node => getComputedStyle(node).outlineStyle)).not.toBe("none");
        await page.keyboard.press("Enter");
        const panel = page.locator("[data-z74-transition-panel]");
        const dissolve = panel.locator('[data-z74-choice="resolve/native/simple/cross-dissolve"]');
        await dissolve.waitFor();
        await focused(panel.getByRole("heading", { name: "Add transition", exact: true }));
        // Closing without choosing saves nothing and returns to the divider, by key and by button.
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await focused(addTransition);
        await page.keyboard.press("Enter");
        await dissolve.waitFor();
        await panel.getByRole("button", { name: "Close", exact: true }).click();
        await focused(addTransition);
        expect(await read()).toEqual(transitionBasis);
        expect(puts).toBe(4);
        await page.keyboard.press("Enter");
        await dissolve.click();
        const applied = await waitRevision(before.revision + 5);
        const intent = applied.document.rowTransitions?.[0];
        expect(intent?.id).toEqual(expect.any(String));
        expect(applied.document.rowTransitions).toEqual([{ id: intent?.id,
          fromRowId: seeded.rowIds[0], toRowId: seeded.rowIds[1], effect: "Cross Dissolve",
          settings: { durationFrames: 12, alignment: "center" }, state: "active" }]);
        expect(applied.document.activeDraft).toEqual(transitionBasis.document.activeDraft);
        expect(applied.document.rowEditRevision).toBe((transitionBasis.document.rowEditRevision ?? 0) + 1);
        await focused(remove);
        expect(await other.count()).toBe(1);
        expect(await divider(1).locator('[data-z20-gap-action="add-transition"]').count()).toBe(0);
        expect(puts).toBe(5);
        await undo();
        expect((await waitRevision(before.revision + 6)).document.rowTransitions ?? []).toEqual([]);
        await focused(addTransition);
        await redo();
        expect((await waitRevision(before.revision + 7)).document.rowTransitions).toEqual([intent]);
        await focused(remove);
        // One occurrence's own length: opened, changed, undone, then saved values shown again on opening.
        const edit = chosen.getByRole("button", { name: "Edit Cross Dissolve", exact: true });
        const frames = panel.getByRole("textbox", { name: /^Duration in frames/u });
        await refresh(await read());
        await edit.click();
        await expect.poll(() => frames.inputValue()).toBe("12");
        expect(await panel.getByRole("button", { name: "Centered", exact: true }).getAttribute("aria-pressed")).toBe("true");
        await frames.fill("7");
        await frames.press("Enter");
        await expect.poll(() => panel.getByRole("alert").textContent()).toBe("Use an even number of frames.");
        expect(puts).toBe(7);
        await frames.fill("16");
        await frames.press("Enter");
        const changed = await waitRevision(before.revision + 8);
        expect(changed.document.rowTransitions).toEqual([{ ...intent, settings: { durationFrames: 16, alignment: "center" } }]);
        await focused(edit);
        await undo();
        expect((await waitRevision(before.revision + 9)).document.rowTransitions).toEqual([intent]);
        await focused(edit);
        await page.reload();
        await ready();
        await remove.waitFor();
        expect(await chosen.locator("[data-z20-transition-id]").textContent()).toContain("Cross Dissolve");
        expect(await chosen.locator("[data-z20-transition-id]").getAttribute("data-z20-transition-id")).toBe(intent?.id);
        await remove.click();
        expect((await waitRevision(before.revision + 10)).document.rowTransitions ?? []).toEqual([]);
        await focused(addTransition);
        await undo();
        expect((await waitRevision(before.revision + 11)).document.rowTransitions).toEqual([intent]);
        await focused(remove);
        // A genuine unrelated structural edit makes the earlier trusted
        // evidence stale. The other exact clip pair must not acquire an intent.
        await divider(3).getByRole("button", { name: "Add row", exact: true }).click();
        const staleBasis = await waitRevision(before.revision + 12);
        const secondBlank = staleBasis.document.activeDraft.blocks.find(block => !oldIds.includes(block.id));
        expect(secondBlank).toMatchObject({ type: "narration", text: "" });
        await focused(page.locator(`[data-prose="${secondBlank?.id}"]`));
        await other.waitFor();
        await other.click();
        await expect.poll(() => panel.textContent()).toContain("Prepare current project timing and source evidence");
        expect(await dissolve.getAttribute("aria-disabled")).toBe("true");
        await dissolve.click({ force: true });
        await panel.getByRole("button", { name: "Done", exact: true }).click();
        expect(await read()).toEqual(staleBasis);
        expect(puts).toBe(12);
        // The refused action did not create an Undo entry: the last real
        // insertion, not a transition, is the next thing Undo removes.
        await undo();
        const afterRefusal = await waitRevision(before.revision + 13);
        expect(afterRefusal.document.activeDraft).toEqual(applied.document.activeDraft);
        expect(afterRefusal.document.rowTransitions).toEqual([intent]);
        const accessPattern = `**/authoring/projects/${projectId}/access`;
        await page.route(accessPattern, route => route.fulfill({ status: 200, contentType: "application/json",
          body: JSON.stringify({ actorId: randomUUID(), role: "viewer", membershipVersion: 1 }) }));
        await page.reload();
        await ready();
        expect(await page.locator("[data-z20-gap-action]").count()).toBe(0);
        expect(puts).toBe(13);
        expect(await read()).toEqual(afterRefusal);
      } finally {
        researchMedia = undefined;
        await page.close();
        await restartHostAndDatabase();
      }
    }, 120_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#2611 saves, changes, removes, undoes and reloads an On Camera dissolve without a Build target at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      try {
        const projectId = await createProject(page, origin, "On Camera writing without a Build target");
        const seeded = multiNarrationDocumentFixture(projectId, ["First presenter row", "Second presenter row"]);
        const [fromRowId, toRowId] = seeded.rowIds;
        for (const row of seeded.document.activeDraft.blocks) {
          if (row.type !== "narration") continue;
          row.overlayEvents = [];
          row.primaryVisualSequence = { id: randomUUID(), version: 1, slots: [{
            id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
            boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
            payload: { kind: "on_camera", presenterChoiceId: null },
          }] };
        }
        await saveDocumentFixture(page, projectId, seeded.document);
        // No installed transition evidence or target; use the real host and saved document.
        const path = `/authoring/projects/${projectId}/document`;
        const read = async () => {
          const response = await appRequest(page, path);
          expect(response.status).toBe(200);
          return response.body as SavedDocument;
        };
        const before = await read();
        const frame = page.locator("#next-frame");
        const ready = () => expect.poll(() => frame.getAttribute("data-state")).toBe("ready");
        const waitRevision = async (delta: number) => {
          await expect.poll(async () => (await read()).revision).toBe(before.revision + delta);
          await expect.poll(() => frame.getAttribute("data-revision")).toBe(String(before.revision + delta));
          await expect.poll(() => frame.getAttribute("data-save")).toBe("saved");
          const saved = await read();
          expect(saved.document.activeDraft).toEqual(before.document.activeDraft);
          return saved.document.rowTransitions ?? [];
        };
        await page.goto(`${origin}/next/?project=${projectId}`);
        await ready();
        const divider = page.locator(`[data-z20-gap-from="${fromRowId}"][data-z20-gap-to="${toRowId}"]`);
        const panel = page.locator("[data-z74-transition-panel]");
        const add = divider.getByRole("button", { name: /^Add transition between /u });
        const remove = divider.getByRole("button", { name: /^Remove transition /u });
        const edit = divider.getByRole("button", { name: "Edit Cross Dissolve", exact: true });
        await divider.hover();
        await add.click();
        const dissolve = panel.locator('[data-z74-choice="resolve/native/simple/cross-dissolve"]');
        await dissolve.waitFor();
        expect(await dissolve.getAttribute("aria-disabled")).not.toBe("true");
        expect(await panel.textContent()).not.toContain("Qualified Resolve Build target");
        await dissolve.click();
        const [intent] = await waitRevision(1);
        expect(intent).toEqual({ id: expect.any(String) as string, fromRowId, toRowId, effect: "Cross Dissolve",
          settings: { durationFrames: 12, alignment: "center" }, state: "active" });
        await panel.waitFor({ state: "detached" });
        await edit.click();
        const frames = panel.getByRole("textbox", { name: /^Duration in frames/u });
        await frames.fill("8");
        await panel.getByRole("button", { name: "Ends at cut", exact: true }).click();
        const changed = [{ ...intent, settings: { durationFrames: 8, alignment: "left" } }];
        expect(await waitRevision(2)).toEqual(changed);
        await panel.waitFor({ state: "detached" });
        await page.reload();
        await ready();
        await edit.click();
        await expect.poll(() => frames.inputValue()).toBe("8");
        expect(await panel.getByRole("button", { name: "Ends at cut", exact: true }).getAttribute("aria-pressed")).toBe("true");
        expect(await panel.textContent()).not.toContain("Qualified Resolve Build target");
        expect(await panel.textContent()).not.toContain("In builds");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await remove.click();
        expect(await waitRevision(3)).toEqual([]);
        await page.keyboard.press("Control+z");
        expect(await waitRevision(4)).toEqual(changed);
        await page.reload();
        await ready();
        await edit.waitFor();
        expect((await read()).document.rowTransitions).toEqual(changed);
        expect(await divider.locator("[data-z20-transition-id]").getAttribute("data-z20-transition-id")).toBe(intent?.id);
      } finally {
        await page.close();
      }
    }, 90_000);

  // The normal host: prepared timing, and no Resolve target.
  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#1178 a saved transition list keeps Cross Dissolve working, and one visit saves length and alignment at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const projectId = await createProject(page, origin, "Saved transition list fixture");
      const seeded = multiNarrationDocumentFixture(projectId, ["First clip", "Second clip", "Third clip"]);
      prepareTransitionFixture(seeded.document);
      await saveDocumentFixture(page, projectId, seeded.document);
      const read = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      try {
        await installTransitionEvidence(await read());
        const settings = () => expect.poll(async () => (await read()).document.rowTransitions?.[0]?.settings);
        const frame = page.locator("#next-frame");
        await page.goto(`${origin}/next/?project=${projectId}`);
        await expect.poll(() => frame.getAttribute("data-state")).toBe("ready");
        const list = page.locator('[data-set-body] [data-sub="trlist"]');
        const openList = async () => {
          await page.locator("[data-gear]").click();
          await page.locator('[data-set-nav="video"]').click();
        };
        await openList();
        const starting = list.getByRole("spinbutton", { name: "Cross Dissolve starting duration in frames" });
        await expect.poll(() => starting.isEnabled()).toBe(true);
        await starting.fill("16");
        await starting.press("Tab");
        await list.locator('[data-ps-saved="transitions"]').waitFor();
        await page.keyboard.press("Escape");
        const divider = page.locator(`[data-z20-gap-from="${seeded.rowIds[0]}"][data-z20-gap-to="${seeded.rowIds[1]}"]`);
        const panel = page.locator("[data-z74-transition-panel]");
        await divider.hover();
        await divider.getByRole("button", { name: /^Add transition between /u }).click();
        const dissolve = panel.locator('[data-z74-choice="resolve/native/simple/cross-dissolve"]');
        await dissolve.waitFor();
        expect(await dissolve.textContent()).toContain("16 frames · centered");
        expect(await dissolve.getAttribute("aria-disabled")).not.toBe("true");
        await dissolve.click();
        await settings().toEqual({ durationFrames: 16, alignment: "center" });
        await panel.waitFor({ state: "detached" });

        const edit = divider.getByRole("button", { name: "Edit Cross Dissolve", exact: true });
        const frames = panel.getByRole("textbox", { name: /^Duration in frames/u });
        // A typed length and then an alignment: one visit, both saved.
        await edit.click();
        await frames.fill("8");
        await panel.getByRole("button", { name: "Ends at cut", exact: true }).click();
        await settings().toEqual({ durationFrames: 8, alignment: "left" });
        await panel.waitFor({ state: "detached" });
        // Done and Close keep a typed length too; Escape leaves it unsaved.
        await edit.click();
        await frames.fill("10");
        await panel.locator(".z74-done").click();
        await settings().toEqual({ durationFrames: 10, alignment: "left" });
        await panel.waitFor({ state: "detached" });
        await edit.click();
        await frames.fill("12");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        // A length that can't be saved says why instead of losing the click.
        await edit.click();
        await expect.poll(() => frames.inputValue()).toBe("10");
        await frames.fill("7");
        await panel.getByRole("button", { name: "Centered", exact: true }).click();
        await expect.poll(() => panel.getByRole("alert").textContent()).toBe("Use an even number of frames.");
        await panel.getByRole("button", { name: "Close", exact: true }).click();
        await panel.waitFor({ state: "detached" });
        expect((await read()).document.rowTransitions?.[0]?.settings).toEqual({ durationFrames: 10, alignment: "left" });

        // S18 4a: removing an effect in use lists each cut and its settings, and changes none of them.
        await openList();
        const removeEffect = list.getByRole("button", { name: "Remove Cross Dissolve", exact: true });
        await expect.poll(() => removeEffect.isEnabled()).toBe(true);
        await removeEffect.click();
        const ask = list.locator("[data-ps-remove-ask]");
        expect(await ask.locator(".ps-remove-head").textContent()).toBe("Cross Dissolve is used at 1 divider. It stays exactly as set.");
        expect(await ask.locator(".ps-remove-use").allTextContents()).toEqual(["· First clip → Second clip · Cross Dissolve · 10 frames · ends at cut"]);
        await expect.poll(() => ask.getByRole("button", { name: "Remove from list", exact: true })
          .evaluate(node => node === document.activeElement)).toBe(true);
        await ask.getByRole("button", { name: "Cancel", exact: true }).click();
        await ask.waitFor({ state: "detached" });
        await expect.poll(() => removeEffect.evaluate(node => node === document.activeElement)).toBe(true);
        await removeEffect.click();
        await ask.getByRole("button", { name: "Remove from list", exact: true }).click();
        const putBack = list.getByRole("button", { name: "Add Cross Dissolve", exact: true });
        await putBack.waitFor();
        expect((await read()).document.rowTransitions?.[0]?.settings).toEqual({ durationFrames: 10, alignment: "left" });
        // Removing it isn't final, even though this host has no Resolve to ask.
        await expect.poll(() => putBack.isEnabled()).toBe(true);
        await putBack.click();
        await expect.poll(() => removeEffect.isEnabled()).toBe(true);
      } finally {
        researchMedia = undefined;
        await page.close();
      }
    }, 90_000);

  it("#677 transition saves at the chosen divider, reloads, removes and supports session Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Transition divider project");
    const seeded = multiNarrationDocumentFixture(projectId, ["First clip", "Second clip", "Third clip", "Fourth clip", "Fifth clip"]);
    seeded.document.activeDraft.blocks.splice(4, 0, {
      type: "section", id: randomUUID(), title: "Another act", orderKey: "section-transition-test", version: 1,
    });
    prepareTransitionFixture(seeded.document);
    await saveDocumentFixture(page, projectId, seeded.document);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => {
      const response = await appRequest(page, path);
      expect(response.status).toBe(200);
      return response.body as SavedDocument;
    };
    const before = await read();
    try {
      await installTransitionEvidence(before);
      await exposeVisualTestApi(page);
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.locator("#script-rows").waitFor({ state: "visible" });
      const divider = (index: number) => page.locator(
        `[data-after-row-id="${seeded.rowIds[index]}"][data-before-row-id="${seeded.rowIds[index + 1]}"]`);
      const chosen = divider(0);
      const other = divider(2);
      const add = chosen.getByRole("button", { name: /^Add transition /u });
      const remove = chosen.getByRole("button", { name: /^Remove transition /u });
      await add.waitFor({ state: "visible" });
      expect(await other.getByRole("button", { name: /^Add transition /u }).count()).toBe(1);
      expect(await chosen.getByRole("button", { name: "Add row", exact: true }).count()).toBe(1);
      expect(await chosen.locator("[data-row-add-options]").count()).toBe(1);
      let puts = 0;
      page.on("request", (request) => {
        if (request.method() === "PUT" && request.url().endsWith(path)) puts++;
      });
      const waitRevision = async (revision: number) => {
        await expect.poll(async () => (await read()).revision).toBe(revision);
        const saved = await read();
        expect(saved.document.activeDraft).toEqual(before.document.activeDraft);
        return saved;
      };
      await add.focus();
      await add.press("Enter");
      const first = await waitRevision(before.revision + 1);
      const intent = first.document.rowTransitions?.[0];
      expect(intent?.id).toEqual(expect.any(String));
      expect(first.document.rowTransitions).toEqual([{ id: intent?.id, fromRowId: seeded.rowIds[0],
        toRowId: seeded.rowIds[1], effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: "center" }, state: "active" }]);
      expect(first.document.rowEditRevision).toBe((before.document.rowEditRevision ?? 0) + 1);
      expect(await other.getByRole("button", { name: /^Add transition /u }).count()).toBe(1);
      expect(await divider(1).locator("[data-row-transition]").count()).toBe(0);
      await page.getByRole("button", { name: "Undo Add transition", exact: true }).click();
      expect((await waitRevision(before.revision + 2)).document.rowTransitions ?? []).toEqual([]);
      await add.click();
      const again = await waitRevision(before.revision + 3);
      const savedIntent = again.document.rowTransitions?.[0];
      expect(savedIntent?.id).toEqual(expect.any(String));
      expect(savedIntent).toMatchObject({ ...intent, id: savedIntent?.id });
      await page.reload();
      await remove.waitFor({ state: "visible" });
      expect(await chosen.locator("[data-row-transition-id]").textContent()).toContain("Cross Dissolve");
      expect(await other.getByRole("button", { name: /^Add transition /u }).count()).toBe(1);
      await remove.click();
      expect((await waitRevision(before.revision + 4)).document.rowTransitions ?? []).toEqual([]);
      await page.getByRole("button", { name: "Undo Remove transition", exact: true }).click();
      expect((await waitRevision(before.revision + 5)).document.rowTransitions).toEqual([savedIntent]);
      expect(puts).toBe(5);
      await page.reload();
      await remove.waitFor({ state: "visible" });
      expect(await other.locator("[data-row-transition-id]").count()).toBe(0);
      expect(await divider(3).locator("[data-row-transition]").count()).toBe(0);
      const current = await read();
      const pairRows = current.document.activeDraft.blocks.filter(row =>
        row.id === seeded.rowIds[0] || row.id === seeded.rowIds[1]);
      const settingsEdit = { kind: "edit_row_transition", transitionId: savedIntent!.id,
        fromRowId: seeded.rowIds[0], toRowId: seeded.rowIds[1],
        expectedFromVersion: pairRows[0]!.version, expectedToVersion: pairRows[1]!.version,
        settings: { durationFrames: 20, alignment: "left" } };
      const queueEdit = (command: unknown) => page.evaluate(async (intent) =>
        await window.__veraVisualTest!.queueCommand(intent, "Edit transition", { structural: true }), command);
      expect(await queueEdit({ ...settingsEdit, settings: { durationFrames: 200, alignment: "center" } })).toBe(false);
      expect(await read()).toEqual(current);
      expect(puts).toBe(5);
      expect(await page.locator("#undo").isEnabled()).toBe(false);
      expect(await queueEdit(settingsEdit)).toBe(true);
      const edited = await waitRevision(before.revision + 6);
      expect(edited.document.rowTransitions).toEqual([{ ...savedIntent, settings: settingsEdit.settings }]);
      await page.getByRole("button", { name: "Undo Edit transition", exact: true }).click();
      expect((await waitRevision(before.revision + 7)).document.rowTransitions).toEqual([savedIntent]);
      expect(await queueEdit(settingsEdit)).toBe(true);
      const persisted = await waitRevision(before.revision + 8);
      await page.reload();
      await remove.waitFor({ state: "visible" });
      expect((await read()).document.rowTransitions).toEqual(persisted.document.rowTransitions);
      const afterEdit = await read();
      const row = afterEdit.document.activeDraft.blocks.find((block) => block.id === seeded.rowIds[2])!;
      const next = afterEdit.document.activeDraft.blocks.find((block) => block.id === seeded.rowIds[3])!;
      const stale = await appRequest(page, "/authoring/command", "POST", {
        document: afterEdit.document, expectedRowEditRevision: afterEdit.document.rowEditRevision ?? 0,
        command: { kind: "add_row_transition", transitionId: randomUUID(), fromRowId: row.id, toRowId: next.id,
          expectedFromVersion: row.version, expectedToVersion: next.version + 1 },
      });
      expect(stale.status).toBe(200);
      expect(stale.body).toMatchObject({ ok: false, document: afterEdit.document,
        diagnostics: [{ code: "ROW_TRANSITION_STALE" }] });
      expect(await read()).toEqual(afterEdit);
      expect(puts).toBe(8);
      expect(await page.locator("#undo").isEnabled()).toBe(false);
    } finally {
      researchMedia = undefined;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 120_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#768 opening and section transition lifecycle at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const projectId = await createProject(page, origin, "Opening and section transitions");
      const seeded = multiNarrationDocumentFixture(projectId, ["Opening clip", "Closing act one", "Opening act two", "Next clip"]);
      const [a, b, c, d] = seeded.rowIds as [string, string, string, string];
      const blocks = seeded.document.activeDraft.blocks;
      const heading = (title: string) => ({ type: "section" as const, id: randomUUID(), title, orderKey: title, version: 1 });
      blocks.splice(blocks.findIndex((block) => block.id === c), 0, heading("Empty act"), heading("Act two"));
      blocks.splice(blocks.findIndex((block) => block.id === a), 0, heading("Act one"));
      prepareTransitionFixture(seeded.document);
      await saveDocumentFixture(page, projectId, seeded.document);
      const path = `/authoring/projects/${projectId}/document`;
      const read = async () => (await appRequest(page, path)).body as SavedDocument;
      const before = await read();
      try {
        await installTransitionEvidence(before);
        await page.goto(`${origin}/classic?project=${projectId}`);
        const opening = page.locator(`[data-row-gap][data-before-row-id="${a}"]`);
        const cross = page.locator(`[data-row-gap][data-before-row-id="${c}"]`);
        const outgoing = page.locator(`[data-row-gap][data-after-row-id="${b}"]:not([data-before-row-id])`);
        const ordinary = page.locator(`[data-row-gap][data-after-row-id="${a}"][data-before-row-id="${b}"]`);
        const next = page.locator(`[data-row-gap][data-before-row-id="${d}"]`);
        const add = (gap: Locator) => gap.getByRole("button", { name: /^Add transition /u });
        const remove = (gap: Locator) => gap.getByRole("button", { name: /^Remove transition /u });
        await add(opening).waitFor({ state: "visible" });
        expect(await add(opening).textContent()).toContain("from black");
        expect(await add(opening).getAttribute("title")).toContain("Build refuses unsupported fades");
        expect(await add(cross).count()).toBe(1);
        expect(await outgoing.locator("[data-row-transition]").count()).toBe(0);
        expect(await ordinary.locator("[data-row-add-options]").count()).toBe(1);
        for (const gap of [opening, cross, outgoing, ordinary]) {
          expect(await gap.getByRole("button", { name: "Add row", exact: true }).count()).toBe(1);
        }
        let puts = 0;
        page.on("request", (request) => {
          if (request.method() === "PUT" && request.url().endsWith(path)) puts++;
        });
        const revision = async (delta: number) => {
          await expect.poll(async () => (await read()).revision).toBe(before.revision + delta);
          const result = await read();
          expect(result.document.activeDraft).toEqual(before.document.activeDraft);
          return result.document.rowTransitions ?? [];
        };
        await add(opening).focus();
        await add(opening).press("Enter");
        const [openIntent] = await revision(1);
        expect(typeof openIntent?.id).toBe("string");
        expect(openIntent).toEqual({ id: openIntent?.id, toRowId: a, effect: "Cross Dissolve",
          settings: { durationFrames: 24, alignment: "right" }, state: "active" });
        expect(await add(ordinary).count()).toBe(1);
        await page.getByRole("button", { name: "Undo Add transition", exact: true }).click();
        expect(await revision(2)).toEqual([]);
        await add(opening).click();
        const [openingSaved] = await revision(3);
        await add(cross).click();
        const [openingAgain, crossSaved] = await revision(4);
        expect(openingAgain).toEqual(openingSaved);
        expect(typeof crossSaved?.id).toBe("string");
        expect(crossSaved).toEqual({ id: crossSaved?.id, fromRowId: b, toRowId: c, effect: "Cross Dissolve",
          settings: { durationFrames: 12, alignment: "center" }, state: "active" });
        expect(await add(ordinary).count()).toBe(0);
        expect(await add(next).count()).toBe(0);
        await page.getByRole("button", { name: "Undo Add transition", exact: true }).click();
        expect(await revision(5)).toEqual([openingSaved]);
        await add(cross).click();
        const both = await revision(6);
        await page.reload();
        await remove(opening).waitFor({ state: "visible" });
        expect(await opening.locator("[data-row-transition-id]").textContent()).toContain("from black");
        expect(await cross.locator("[data-row-transition-id]").count()).toBe(1);
        expect(await page.locator("[data-row-transition-id]").count()).toBe(2);
        await remove(cross).click();
        expect(await revision(7)).toEqual([openingSaved]);
        await page.getByRole("button", { name: "Undo Remove transition", exact: true }).click();
        expect(await revision(8)).toEqual(both);
        await remove(opening).click();
        expect(await revision(9)).toEqual([both[1]]);
        await page.getByRole("button", { name: "Undo Remove transition", exact: true }).click();
        expect(await revision(10)).toEqual(both);
        await page.reload();
        await remove(cross).waitFor({ state: "visible" });
        expect(await page.locator("[data-row-transition-id]").count()).toBe(2);
        const current = await read();
        const row = current.document.activeDraft.blocks.find((block) => block.id === c)!;
        const from = current.document.activeDraft.blocks.find((block) => block.id === b)!;
        const rejected = async (command: unknown, code: string) => {
          const response = await appRequest(page, "/authoring/command", "POST", {
            document: current.document, expectedRowEditRevision: current.document.rowEditRevision ?? 0, command,
          });
          expect(response.status).toBe(200);
          expect(response.body).toMatchObject({ ok: false, document: current.document, diagnostics: [{ code }] });
        };
        await rejected({ kind: "remove_row_transition", transitionId: both[1]!.id, fromRowId: b, toRowId: c,
          expectedFromVersion: from.version, expectedToVersion: row.version + 1 }, "ROW_TRANSITION_STALE");
        await rejected({ kind: "add_row_transition", transitionId: randomUUID(), fromRowId: b, toRowId: c,
          expectedFromVersion: from.version, expectedToVersion: row.version }, "ROW_TRANSITION_PAIR_OCCUPIED");
        await rejected({ kind: "add_row_transition", transitionId: randomUUID(), toRowId: c,
          expectedToVersion: row.version }, "ROW_TRANSITION_PAIR_INVALID");
        expect(await read()).toEqual(current);
        expect(puts).toBe(10);
        expect(await page.locator("#undo").isEnabled()).toBe(false);
        // A section-edge gap still inserts an ordinary row in its own section.
        await outgoing.getByRole("button", { name: "Add row", exact: true }).click();
        await expect.poll(async () => (await read()).revision).toBe(before.revision + 11);
        const inserted = await read();
        const at = inserted.document.activeDraft.blocks.findIndex((block) => block.id === b);
        expect(inserted.document.activeDraft.blocks[at + 1]?.type).toBe("narration");
        expect(inserted.document.activeDraft.blocks[at + 2]?.type).toBe("section");
        await page.getByRole("button", { name: "Undo Add row", exact: true }).click();
        expect(await revision(12)).toEqual(both);
      } finally {
        researchMedia = undefined;
        await restartHostAndDatabase();
        await page.close();
      }
    }, 150_000);

  it("#677 transition uses current row versions after typing and can remove a separated reviewed intent", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Transition review project");
    const seeded = multiNarrationDocumentFixture(projectId, ["First clip", "Second clip", "Third clip"]);
    prepareTransitionFixture(seeded.document);
    await saveDocumentFixture(page, projectId, seeded.document);
    const path = `/authoring/projects/${projectId}/document`;
    const read = async () => (await appRequest(page, path)).body as SavedDocument;
    const [a, b, c] = seeded.rowIds;
    const row = page.locator(`[data-row-id="${a}"]`);
    const chosen = page.locator(`[data-after-row-id="${a}"][data-before-row-id="${b}"]`);
    const add = chosen.getByRole("button", { name: /^Add transition /u });
    const remove = chosen.getByRole("button", { name: /^Remove transition /u });
    const editor = row.locator("[data-narration-editor]");
    try {
      const refreshEvidence = await installTransitionEvidence(await read());
      await page.goto(`${origin}/classic?project=${projectId}`);
      await add.waitFor({ state: "visible" });
      await editor.click();
      await editor.press("End");
      await editor.press("x");
      await waitForNarrationText(page, projectId, a!, "First clipx");
      const changed = await read();
      // Typing invalidates the prior timing observations. The same divider
      // must refuse rather than saving a guessed default or stale geometry.
      await add.click();
      await expect.poll(async () => await page.locator("#save-status").textContent()).toMatch(/timing/i);
      expect(await read()).toEqual(changed);
      await refreshEvidence(changed);
      await add.click();
      await expect.poll(async () => (await read()).document.rowTransitions?.length ?? 0).toBe(1);
      await editor.click();
      await editor.press("End");
      await editor.press("y");
      await waitForNarrationText(page, projectId, a!, "First clipxy");
      await remove.click();
      await expect.poll(async () => (await read()).document.rowTransitions?.length ?? 0).toBe(0);
      await refreshEvidence(await read());
      await add.click();
      await expect.poll(async () => (await read()).document.rowTransitions?.length ?? 0).toBe(1);
      const savedIntent = (await read()).document.rowTransitions?.[0];
      await page.locator("#open-sorting").click();
      await page.getByRole("button", { name: "Move Third clip up" }).click();
      await page.locator("#sorting-accept").click();
      await expect.poll(async () => (await read()).document.rowTransitions?.[0]?.state).toBe("needs_review");
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((item) => item.id)).toEqual([a, c, b]);
      await page.reload();
      const openReview = async () => {
        await row.hover();
        await row.locator("[data-row-action-trigger]").click();
        return row.getByRole("menuitem", { name: /^Remove reviewed transition /u });
      };
      await (await openReview()).click({ timeout: 5_000 });
      await expect.poll(async () => (await read()).document.rowTransitions?.length ?? 0).toBe(0);
      await page.getByRole("button", { name: "Undo Remove transition", exact: true }).click();
      await expect.poll(async () => (await read()).document.rowTransitions).toEqual([{ ...savedIntent, state: "needs_review" }]);
      await page.reload();
      await (await openReview()).click();
      await expect.poll(async () => (await read()).document.rowTransitions?.length ?? 0).toBe(0);
      await row.hover();
      await row.locator("[data-row-action-trigger]").click();
      page.once("dialog", async (dialog) => await dialog.accept());
      await row.getByRole("menuitem", { name: "Delete row" }).click();
      await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((item) => item.id)).toEqual([c, b]);
    } finally {
      researchMedia = undefined;
      await restartHostAndDatabase();
      await page.close();
    }
  }, 120_000);

  it("adds and deletes rows, with one Undo restoring each row operation", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Row operation project");
    const seeded = editableDocumentFixture(projectId, "keep this row");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    await waitForNarrationCount(page, projectId, 1);

    const addRow = page.getByRole("button", { name: "Add row" }).last();
    await addRow.scrollIntoViewIfNeeded();
    await addRow.hover();
    await addRow.click();
    await waitForNarrationCount(page, projectId, 2);
    let rows = await narrationRowsFromApi(page, projectId);
    let addedRowId = rows.find((row) => row.id !== seeded.rowId)?.id;
    expect(addedRowId).toBeTruthy();

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await waitForNarrationCount(page, projectId, 1);

    const secondAddRow = page.getByRole("button", { name: "Add row" }).last();
    await secondAddRow.scrollIntoViewIfNeeded();
    await secondAddRow.hover();
    await secondAddRow.click();
    await waitForNarrationCount(page, projectId, 2);
    rows = await narrationRowsFromApi(page, projectId);
    addedRowId = rows.find((row) => row.id !== seeded.rowId)?.id;
    expect(addedRowId).toBeTruthy();
    if (!addedRowId) return;

    const addedRow = page.locator(`[data-row-id="${addedRowId}"]`);
    const rowActions = addedRow.locator("[data-row-action-trigger]");
    await addedRow.hover();
    await rowActions.click();
    const deleteRow = addedRow.getByRole("menuitem", { name: "Delete row" });
    await deleteRow.waitFor({ state: "visible" });
    page.once("dialog", async (dialog) => await dialog.accept());
    await deleteRow.click();
    await waitForNarrationCount(page, projectId, 1);

    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await waitForNarrationCount(page, projectId, 2);
    rows = await narrationRowsFromApi(page, projectId);
    expect(rows.map((row) => row.id)).toContain(addedRowId);
    await page.close();
  }, 90_000);

  it("selects a contiguous row range, deletes it, and restores the range with Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Range selection project");
    const seeded = multiNarrationDocumentFixture(projectId, ["first row", "second row", "third row"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    await waitForNarrationCount(page, projectId, seeded.rowIds.length);

    const firstRow = page.locator(`[data-row-id="${seeded.rowIds[0]}"]`);
    const secondRow = page.locator(`[data-row-id="${seeded.rowIds[1]}"]`);
    await firstRow.hover();
    await firstRow.locator("[data-row-action-trigger]").click();
    await firstRow.getByRole("menuitem", { name: "Select range" }).click();
    await secondRow.locator(".narration-cell").click();

    const deleteGroup = page.getByRole("button", { name: "Delete selected rows" });
    await deleteGroup.waitFor({ state: "visible" });
    page.once("dialog", async (dialog) => await dialog.accept());
    await deleteGroup.click();
    await waitForNarrationCount(page, projectId, 1);
    expect((await narrationRowsFromApi(page, projectId)).map((row) => row.id)).toEqual([seeded.rowIds[2]]);

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await waitForNarrationCount(page, projectId, seeded.rowIds.length);
    expect((await narrationRowsFromApi(page, projectId)).map((row) => row.id)).toEqual(seeded.rowIds);
    await page.close();
  }, 90_000);

  it("#675 Sorting isolates keyboard moves, discards without saving, accepts once and survives reload", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Sorting trial project");
    const seeded = multiNarrationDocumentFixture(projectId, ["Opening words", "Middle words", "Closing words"]);
    const parkedRow = { type: "note_draft" as const, id: randomUUID(), orderKey: "parked",
      text: "Saved sorting material", state: "excluded" as const, version: 1 };
    seeded.document.stash = [{ id: randomUUID(), rows: [parkedRow], supportingItems: [] }];
    seeded.document.stashOutline = [{ rowId: parkedRow.id, kind: "row", parentRowId: null, sectionId: null }];
    await saveDocumentFixture(page, projectId, seeded.document);
    const path = `/authoring/projects/${projectId}/document`;
    const saved = async () => (await appRequest(page, path)).body as SavedDocument;
    const baseline = await saved();
    const original = baseline.document.activeDraft.blocks.map((row) => row.id);
    const reordered = [original[1], original[0], ...original.slice(2)];
    let puts = 0;
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith(path)) puts++;
    });
    const draftOrder = () => page.locator("#script-rows .script-row").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-row-id")));
    const trialOrder = () => page.locator("[data-sorting-row-id]").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-sorting-row-id")));
    const open = async () => {
      await page.locator("#open-sorting").click();
      expect(await page.locator("#sorting-heading").evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await page.locator("#script-rows").isVisible()).toBe(true);
      expect(await page.locator("#script-rows [contenteditable]:visible").count()).toBe(0);
      expect(await page.locator(".script-paper").count()).toBe(1);
      expect(await page.locator("#sorting-view").evaluate((el) => getComputedStyle(el).zoom))
        .toBe(await page.locator(".script-paper").evaluate((el) => getComputedStyle(el).zoom));
      expect(await trialOrder()).toEqual(original);
      expect(await page.locator("#undo").isVisible()).toBe(false);
    };
    const move = async () => {
      const up = page.getByRole("button", { name: "Move Middle words up" });
      await up.focus();
      await up.press("Enter");
      await expect.poll(trialOrder).toEqual(reordered);
      const down = page.getByRole("button", { name: "Move Middle words down" });
      expect(await down.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await saved()).toEqual(baseline);
      expect(puts).toBe(0);
    };
    await page.reload();
    await open();
    await move();
    await page.locator("#open-stash").click();
    expect(await page.locator("#stash-panel").isVisible()).toBe(true);
    expect(await page.locator("[data-stash-form]").isVisible()).toBe(true);
    expect(await page.locator(`[data-stash-row-id="${parkedRow.id}"]`).innerText()).toContain(parkedRow.text);
    await page.locator("[data-stash-close]").click();
    await page.getByRole("button", { name: "← Back to script" }).click();
    expect(await page.locator("#script-rows").isVisible()).toBe(true);
    expect(await draftOrder()).toEqual(reordered);
    expect(await page.locator("#script-rows [contenteditable]").count()).toBe(0);
    await page.getByRole("button", { name: "Return to Sorting" }).click();
    expect(await trialOrder()).toEqual(reordered);
    expect(await saved()).toEqual(baseline);
    page.once("dialog", async (dialog) => await dialog.accept());
    await page.locator("#sorting-discard").click();
    expect(await page.locator("#open-sorting").evaluate((el) => el === document.activeElement)).toBe(true);
    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await draftOrder()).toEqual(original);
    expect(await saved()).toEqual(baseline);
    await open();
    await move();
    // Escape is a discard path, never an acceptance shortcut.
    page.once("dialog", async (dialog) => await dialog.accept());
    await page.keyboard.press("Escape");
    expect(await page.locator("#sorting-view").isVisible()).toBe(false);
    expect(await saved()).toEqual(baseline);
    await open();
    await move();
    await page.locator("#sorting-accept").click();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks.map((row) => row.id)).toEqual(reordered);
    expect(puts).toBe(1);
    expect(await page.locator("#undo").getAttribute("aria-label")).toBe("Undo Sort rows");
    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await draftOrder()).toEqual(reordered);
    expect((await saved()).revision).toBe(baseline.revision + 1);
    await page.close();
  }, 90_000);

  it("#675 Sorting refuses acceptance after another saved revision", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Stale Sorting project");
    const seeded = multiNarrationDocumentFixture(projectId, ["Opening words", "Middle words", "Closing words"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.reload();
    await page.locator("#open-sorting").click();
    await page.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => page.locator("#sorting-accept").isEnabled()).toBe(true);
    const path = `/authoring/projects/${projectId}/document`;
    const baseline = (await appRequest(page, path)).body as SavedDocument;
    const other = await context.newPage();
    await other.goto(`${origin}/classic?project=${projectId}`);
    await other.locator("#script-rows").waitFor({ state: "visible" });
    const changed = await appRequest(other, path, "PUT", {
      expectedRevision: baseline.revision, clientMutationId: randomUUID(),
      document: { ...baseline.document, title: "Newer saved revision" },
    });
    expect(changed.status).toBe(200);
    const newer = (await appRequest(other, path)).body as SavedDocument;
    let puts = 0;
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith(path)) puts++;
    });
    await page.locator("#sorting-accept").click();
    await expect.poll(() => page.locator("#sorting-status").textContent()).toContain("saved script changed");
    expect(await page.locator("#sorting-view").isVisible()).toBe(true);
    expect(puts).toBe(0);
    expect((await appRequest(page, path)).body).toEqual(newer);
    page.once("dialog", async (dialog) => await dialog.accept());
    await page.locator("#sorting-discard").click();
    await page.reload();
    await page.locator("#script-rows").waitFor({ state: "visible" });
    expect(await page.locator("#script-title").textContent()).toBe("Newer saved revision");
    expect(await page.locator("#script-rows .script-row").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-row-id")))).toEqual(baseline.document.activeDraft.blocks.map((row) => row.id));
    await other.close();
    await page.close();
  }, 90_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#616 edits a nested saved group and restores it through reload at $width × $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Saved Stash group");
        const fixture = multiNarrationDocumentFixture(projectId, ["Group opening", "Group ending", "Keep in script"]);
        const [first, second, remaining] = fixture.rowIds as [string, string, string];
        const noteId = randomUUID();
        const groupId = randomUUID();
        const sectionId = randomUUID();
        const noteText = "[keep] these takes";
        const note: Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }> = {
          type: "narration", id: noteId, orderKey: "saved-note", text: noteText, tokens: narrationWords(noteText),
          primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
            kind: "content", id: randomUUID(), version: 1, relation: { kind: "base" },
            boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
            payload: { kind: "on_camera", presenterChoiceId: null },
          }] },
          overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
        };
        const withSection = applyRowEditV2(fixture.document, fixture.document.rowEditRevision ?? 0,
          { kind: "create_stash_section", sectionId, title: "Alternate takes" });
        expect(withSection.ok).toBe(true);
        const withNote = applyRowEditV2(withSection.document, withSection.document.rowEditRevision!,
          { kind: "create_stash_note", row: note, bundleId: randomUUID(), sectionId,
            parentRowId: null, afterRowId: null });
        expect(withNote.ok, JSON.stringify(withNote.diagnostics)).toBe(true);
        const withGroup = applyRowEditV2(withNote.document, withNote.document.rowEditRevision!,
          { kind: "stash_group_rows", rowIds: [first, second], groupId, bundleId: randomUUID(),
            sectionId, parentRowId: noteId, afterRowId: null });
        expect(withGroup.ok, JSON.stringify(withGroup.diagnostics)).toBe(true);
        await saveDocumentFixture(page, projectId, withGroup.document);
        const path = `/authoring/projects/${projectId}/document`;
        const saved = async () => (await appRequest(page, path)).body as SavedDocument;
        const baseline = await saved();
        await page.reload();
        await page.getByRole("button", { name: "Stash", exact: true }).click();
        const stash = page.locator("#stash-panel");
        const group = stash.locator(`[data-stash-group-id="${groupId}"]`);
        await group.waitFor({ state: "visible" });
        const edit = group.getByRole("button", { name: /^Edit group/u }).first();
        let releaseProjection!: () => void;
        const projectionGate = new Promise<void>((resolve) => { releaseProjection = resolve; });
        let noteProjectionRequested!: () => void;
        const projectionRequested = new Promise<void>((resolve) => { noteProjectionRequested = resolve; });
        await page.route("**/authoring/projection", async (route) => {
          if (route.request().postData()?.includes('"title":"Saved rows"')) {
            noteProjectionRequested();
            await projectionGate;
          }
          await route.continue();
        });
        const dialog = page.locator(".stash-row-editor");
        const firstEditor = dialog.locator(`[data-row-id="${first}"] [data-narration-editor]`);
        try {
          await edit.click();
          await projectionRequested;
          expect(await firstEditor.count()).toBe(0);
        } finally {
          releaseProjection();
        }

        let releaseEdit!: () => void;
        const editGate = new Promise<void>((resolve) => { releaseEdit = resolve; });
        let noteEditRequested!: () => void;
        const editRequested = new Promise<void>((resolve) => { noteEditRequested = resolve; });
        await page.route("**/authoring/command", async (route) => {
          noteEditRequested();
          await editGate;
          await route.continue();
        }, { times: 1 });
        const keepEditing = dialog.getByRole("button", { name: "Keep editing" });
        try {
          await selectText(firstEditor, "Group opening".length, "Group opening".length);
          await page.keyboard.insertText("!");
          await editRequested;
          await dialog.getByRole("button", { name: "Close saved row editor" }).click();
          expect(await dialog.isVisible()).toBe(true);
          expect(await keepEditing.isVisible()).toBe(false);
        } finally {
          releaseEdit();
        }
        await keepEditing.click();
        expect(await saved()).toEqual(baseline);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        expect(await saved()).toEqual(baseline);
        await edit.click();
        await selectText(firstEditor, "Group opening".length, "Group opening".length);
        await page.keyboard.insertText("!");
        await dialog.locator(".stash-row-editor__add").click();
        await expect.poll(() => dialog.locator("[data-narration-editor]").count()).toBe(3);
        const newMember = dialog.locator(`.script-row:not([data-row-id="${first}"], [data-row-id="${second}"]) [data-narration-editor]`);
        await newMember.press("N");
        await newMember.press("e");
        let releaseLastEdit!: () => void;
        const lastEditGate = new Promise<void>((resolve) => { releaseLastEdit = resolve; });
        let noteLastEditRequested!: () => void;
        const lastEditRequested = new Promise<void>((resolve) => { noteLastEditRequested = resolve; });
        await page.route("**/authoring/command", async (route) => {
          const body = route.request().postDataJSON() as {
            command?: { kind?: string; insertedText?: string };
          } | null;
          const command = body?.command;
          if (command?.kind === "edit_narration_text" && command.insertedText === "w") {
            noteLastEditRequested();
            await lastEditGate;
          }
          await route.continue();
        });
        try {
          await newMember.press("w");
          await lastEditRequested;
          await dialog.locator(`[data-row-id="${second}"]`).getByRole("button", { name: /^Remove .* from group$/u }).click();
        } finally {
          releaseLastEdit();
        }
        await expect.poll(() => dialog.locator("[data-narration-editor]").count()).toBe(2);
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await expect.poll(async () => ({
          revision: (await saved()).revision,
          status: await dialog.isVisible() ? await dialog.locator(".stash-row-editor__status").textContent() : "",
          draftStatus: (await page.locator("#save-status").textContent())?.startsWith("Saved") ? "" :
            await page.locator("#save-status").textContent(),
        })).toEqual({ revision: baseline.revision + 1, status: "", draftStatus: "" });
        const edited = await saved();
        expect(edited.document.stashGroups?.[0]?.rowIds[0]).toBe(first);
        expect(edited.document.stashGroups?.[0]?.rowIds).not.toContain(second);
        expect(edited.document.stashGroups?.[0]?.rowIds).toHaveLength(2);
        const addedId = edited.document.stashGroups?.[0]?.rowIds[1];
        expect(edited.document.stash?.flatMap((bundle) => bundle.rows).find((row) => row.id === addedId))
          .toMatchObject({ text: "New" });
        expect(edited.document.stash?.flatMap((bundle) => bundle.rows).find((row) => row.id === first))
          .toMatchObject({ text: "Group opening!" });
        await page.getByRole("button", { name: "Undo Save Stash group" }).click();
        await expect.poll(async () => (await saved()).document.stash).toEqual(baseline.document.stash);
        await page.reload();
        await page.getByRole("button", { name: "Stash", exact: true }).click();
        expect(await group.isVisible()).toBe(true);
        expect(await page.locator(`#script-rows [data-row-id="${remaining}"]`).isVisible()).toBe(true);
        expect(await page.locator(`#script-rows [data-row-id="${first}"]`).count()).toBe(0);
        const targetRow = page.locator(`#script-rows [data-row-id="${remaining}"]`);
        await group.locator(".stash-entry-text").dragTo(targetRow, { targetPosition: { x: 30, y: 2 } });
        await expect.poll(async () => (await saved()).document.activeDraft.blocks.some((row) => row.id === first)).toBe(true);
        await expect.poll(() => group.count()).toBe(0);
        await page.getByRole("button", { name: "Undo Place Stash group" }).click();
        await expect.poll(async () => (await saved()).document.stashGroups?.[0]?.rowIds).toEqual([first, second]);
        await group.waitFor({ state: "visible" });
      } finally { await page.close(); }
    }, 60_000,
  );

  it("#616 keeps completed ancestors visible and restores named Stash structure with Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stash outline and sections");
      const fixture = editableDocumentFixture(projectId, "Spoken scene");
      const sectionId = randomUUID();
      const parent = researchNestedNote(861000);
      const child = researchNestedNote(862000);
      fixture.document.stash = [
        { id: randomUUID(), rows: [parent], supportingItems: [] },
        { id: randomUUID(), rows: [child], supportingItems: [] },
      ];
      fixture.document.stashSections = [{ id: sectionId, title: "Earlier ideas", rowIds: [] }];
      fixture.document.stashOutline = [
        { rowId: parent.id, kind: "note", parentRowId: null, sectionId },
        { rowId: child.id, kind: "note", parentRowId: parent.id, sectionId },
      ];
      await saveDocumentFixture(page, projectId, fixture.document);
      const path = `/authoring/projects/${projectId}/document`;
      const saved = async () => (await appRequest(page, path)).body as SavedDocument;
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      const parentEntry = page.locator(`[data-stash-row-id="${parent.id}"]`);
      const childEntry = page.locator(`[data-stash-row-id="${child.id}"]`);
      const checkbox = (entry: Locator) => entry.locator("input[type=checkbox]").first();
      const beforeCount = await page.locator("[data-stash-count]").innerText();
      await checkbox(parentEntry).check();
      await expect.poll(async () => (await saved()).document.stash?.[0]?.rows[0]).toMatchObject({
        stashChecklist: { completed: true },
      });
      await page.getByRole("checkbox", { name: "Hide completed" }).check();
      expect(await parentEntry.isVisible()).toBe(true);
      expect(await childEntry.isVisible()).toBe(true);
      await checkbox(childEntry).click();
      await expect.poll(() => parentEntry.count()).toBe(0);
      expect(await page.locator("[data-stash-count]").innerText()).toBe(beforeCount);
      await page.getByRole("checkbox", { name: "Hide completed" }).uncheck();
      const named = page.locator(`[data-stash-section="${sectionId}"]`);
      await named.getByRole("button", { name: "Rename section" }).click();
      await named.getByRole("textbox", { name: "Stash section name" }).fill("Renamed ideas");
      await named.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(async () => (await saved()).document.stashSections?.[0]?.title).toBe("Renamed ideas");
      await named.getByRole("button", { name: "Delete section" }).click();
      await expect.poll(async () => (await saved()).document.stashOutline).toEqual([
        { rowId: parent.id, kind: "note", parentRowId: null, sectionId: null },
        { rowId: child.id, kind: "note", parentRowId: parent.id, sectionId: null },
      ]);
      await page.getByRole("button", { name: "Undo Delete Stash section" }).click();
      await expect.poll(async () => (await saved()).document.stashSections?.[0]?.title).toBe("Renamed ideas");
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      expect(await named.getByRole("heading", { name: "Renamed ideas" }).isVisible()).toBe(true);
      expect(await childEntry.getAttribute("data-parent-row-id")).toBe(parent.id);
      await checkbox(parentEntry).uncheck();
      await expect.poll(async () => (await saved()).document.stash?.[0]?.rows[0]).toMatchObject({
        stashChecklist: { completed: false },
      });
      await expect.poll(() => page.locator("#open-prompter").isEnabled()).toBe(true);
      await parentEntry.locator('[data-saved-action="place_stash_rows"]').click();
      expect(await page.locator("[data-stash-saved-description]").innerText()).toContain("Places 1 row");
      await page.locator("#stash-saved-destination").selectOption("0");
      await page.getByRole("button", { name: "Place in script", exact: true }).click();
      const copyId = async () => (await saved()).document.activeDraft.blocks.find((row) =>
        row.type === "narration" && row.stashOrigin?.sourceNoteRowId === parent.id)?.id;
      await expect.poll(copyId).toBeTruthy();
      const copy = page.locator(`#script-rows [data-row-id="${await copyId()}"]`);
      await copy.hover();
      await copy.locator("[data-row-action-trigger]").click();
      await copy.getByRole("menuitem", { name: "Return to stash" }).click();
      await expect.poll(copyId).toBeUndefined();
      expect((await saved()).document.stash?.[0]?.rows[0]).toMatchObject({ stashChecklist: { completed: false } });
    } finally { await page.close(); }
  }, 50_000);

  it("#616 replaces an attached clip, undoes detaching, and releases footage when its note is blanked", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stash attached footage");
      const fixture = editableDocumentFixture(projectId, "Spoken scene");
      const note = researchNote(863000);
      const oldClip = researchOccurrence(864000, false);
      note.attachedFootage = { clip: oldClip };
      fixture.document.stash = [{ id: randomUUID(), rows: [note], supportingItems: [] }];
      fixture.document.stashOutline = [{ rowId: note.id, kind: "note", parentRowId: null, sectionId: null }];
      await saveDocumentFixture(page, projectId, fixture.document);
      const path = `/authoring/projects/${projectId}/document`;
      const saved = async () => (await appRequest(page, path)).body as SavedDocument;
      const attachment = async () => {
        const row = (await saved()).document.stash?.flatMap((bundle) => bundle.rows).find((item) => item.id === note.id);
        return row?.type === "narration" ? row.attachedFootage?.clip.id : undefined;
      };
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      const entry = page.locator(`[data-stash-row-id="${note.id}"]`);
      await entry.getByRole("button", { name: "Choose logged clip…" }).click();
      await page.getByRole("button", { name: "Choose footage: Frozen research source" }).click();
      await expect.poll(attachment).not.toBe(oldClip.id);
      await entry.locator(".stash-attached-footage").waitFor();
      const replacement = await attachment();
      expect(replacement).toBeTruthy();
      expect((await saved()).document.stashOutline).toContainEqual({
        rowId: oldClip.id, kind: "clip", parentRowId: note.id, sectionId: null,
      });
      await entry.getByRole("button", { name: "Detach footage" }).click();
      await expect.poll(attachment).toBeUndefined();
      await page.getByRole("button", { name: "Undo Detach Stash footage" }).click();
      await expect.poll(attachment).toBe(replacement);

      const beforeDelete = (await saved()).document;
      await entry.getByRole("button", { name: "Delete saved item" }).click();
      await expect.poll(async () => (await saved()).document.stash).toEqual([]);
      await expect.poll(() => page.locator("[data-stash-status]").textContent()).toContain("Frozen research source");
      await page.getByRole("button", { name: "Undo Delete saved Stash material" }).click();
      await expect.poll(async () => (await saved()).document.stash).toEqual(beforeDelete.stash);
      expect((await saved()).document.stashOutline).toEqual(beforeDelete.stashOutline);

      await entry.getByRole("button", { name: "Edit note", exact: true }).click();
      await entry.getByRole("textbox", { name: /^Edit note:/u }).fill("");
      await entry.getByRole("button", { name: "Save note", exact: true }).click();
      await expect.poll(() => entry.count()).toBe(0);
      expect((await saved()).document.stashOutline).toContainEqual({
        rowId: replacement, kind: "clip", parentRowId: null, sectionId: null,
      });
    } finally { await page.close(); }
  }, 50_000);

  it("#749 keeps the Stash clip picker open across unrelated Draft typing", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stash picker with Draft edit");
      const fixture = editableDocumentFixture(projectId, "Spoken scene");
      await saveDocumentFixture(page, projectId, fixture.document);
      const saved = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await page.locator("[data-stash-add-clip]").click();
      const choice = page.getByRole("button", { name: "Choose footage: Frozen research source" });
      await choice.waitFor();
      await page.locator(`[data-row-id="${fixture.rowId}"] [data-narration-editor]`).fill("Spoken scene corrected");
      await expect.poll(async () => (await saved()).document.activeDraft.blocks.find((row) => row.id === fixture.rowId)).toMatchObject({ text: "Spoken scene corrected" });
      const before = await saved();
      await choice.click();
      await expect.poll(async () => (await saved()).document.stash?.flatMap((bundle) => bundle.rows).filter((row) =>
        row.type === "visual_only" && row.researchClip?.clipId === loggedClip.id).length ?? 0).toBe(1);
      const after = await saved();
      expect(after.revision).toBe(before.revision + 1);
      expect(after.document.activeDraft.blocks).toEqual(before.document.activeDraft.blocks);
      await page.getByRole("button", { name: "Undo Add footage to Stash" }).click();
      await expect.poll(async () => (await saved()).document.stash ?? []).toEqual(before.document.stash ?? []);
      expect((await saved()).document.activeDraft.blocks).toEqual(before.document.activeDraft.blocks);
    } finally { await page.close(); }
  }, 50_000);

  it("#749 refuses an open clip picker after Undo changes its Stash attachment", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stale Stash attachment picker");
      const fixture = editableDocumentFixture(projectId, "Spoken scene");
      const note = researchNote(863000);
      const oldClip = researchOccurrence(864000, false);
      note.attachedFootage = { clip: oldClip };
      fixture.document.stash = [{ id: randomUUID(), rows: [note], supportingItems: [] }];
      fixture.document.stashOutline = [{ rowId: note.id, kind: "note", parentRowId: null, sectionId: null }];
      await saveDocumentFixture(page, projectId, fixture.document);
      const saved = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
      const initial = await saved();
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      const entry = page.locator(`[data-stash-row-id="${note.id}"]`);
      await entry.getByRole("button", { name: "Detach footage" }).click();
      await expect.poll(async () => (await saved()).revision).toBe(initial.revision + 1);
      await entry.getByRole("button", { name: "Choose logged clip…" }).click();
      const choice = page.getByRole("button", { name: "Choose footage: Frozen research source" });
      await choice.waitFor();
      await page.getByRole("button", { name: "Undo Detach Stash footage" }).click();
      await expect.poll(async () => (await saved()).document.stash).toEqual(initial.document.stash);
      const before = await saved();
      await choice.click();
      await expect.poll(() => page.locator("#save-status").textContent()).toContain("Stash changed. Choose the clip again.");
      expect(await saved()).toEqual(before);
      expect(await choice.isVisible()).toBe(true);
    } finally { await page.close(); }
  }, 50_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])("#616 adds logged footage to Stash during Sorting and checks the saved result at $width x $height", async (viewport) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      await page.setViewportSize(viewport);
      const projectId = await createProject(page, origin, "Sorting with logged footage");
      const fixture = multiNarrationDocumentFixture(projectId, ["Opening words", "Closing words"]);
      await saveDocumentFixture(page, projectId, fixture.document);
      const path = `/authoring/projects/${projectId}/document`;
      const saved = async () => (await appRequest(page, path)).body as SavedDocument;
      const before = await saved();
      await page.reload();
      await page.getByRole("button", { name: "Sort rows", exact: true }).click();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await page.locator("[data-stash-add-clip]").click();
      await page.getByRole("heading", { name: "Choose logged footage for Stash" }).waitFor();
      expect(await page.getByRole("button", { name: "Quotes", exact: true }).isDisabled()).toBe(true);
      expect(await page.getByRole("button", { name: "Stills", exact: true }).isDisabled()).toBe(true);
      expect(await page.getByRole("button", { name: "Add quote to Stash" }).count()).toBe(0);
      expect(await page.getByRole("button", { name: "Add still to Stash" }).count()).toBe(0);
      await page.getByRole("button", { name: "Choose footage: Frozen research source" }).click();
      const clip = page.locator('[data-stash-kind="clip"]').filter({ hasText: "Frozen research source" });
      await clip.waitFor();
      expect(await saved()).toEqual(before);
      await page.getByRole("button", { name: "Accept", exact: true }).click();
      await page.getByRole("button", { name: "Sort rows", exact: true }).waitFor();
      const after = await saved();
      expect(after.revision).toBe(before.revision + 1);
      expect(after.document.activeDraft.blocks).toEqual(before.document.activeDraft.blocks);
      const added = after.document.stash?.flatMap((bundle) => bundle.rows).find((row) =>
        row.type === "visual_only" && row.researchClip?.clipId === loggedClip.id);
      expect(added).toMatchObject({ type: "visual_only", researchClip: { clipId: loggedClip.id } });
      await page.reload();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      expect(await clip.isVisible()).toBe(true);
    } finally { await page.close(); }
  }, 50_000);

  it("#616 moves one visual through Stash and restores its source trim with Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stash visual transfer");
      const fixture = draggableVisualFixture(projectId);
      await saveDocumentFixture(page, projectId, fixture.document);
      const path = `/authoring/projects/${projectId}/document`;
      const saved = async () => (await appRequest(page, path)).body as SavedDocument;
      await page.reload();
      const source = page.locator(`[data-slot-id="${fixture.movedSlotId}"].visual-card`);
      await source.waitFor();
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      await source.dragTo(page.locator('[data-stash-drop-section=""]'));
      const stashed = page.locator('#stash-panel [data-stash-kind="clip"]');
      await stashed.waitFor();
      const staged = await saved();
      const rows = staged.document.stash?.flatMap((bundle) => bundle.rows) ?? [];
      const clip = rows.find((row) => row.type === "visual_only" && row.payload.payloadId === fixture.movedPayload.payloadId);
      expect(clip?.type === "visual_only" && clip.visualOnlyTiming.selectedSourceRange)
        .toEqual(fixture.movedPayload.selectedSourceRange);
      const receiving = page.locator(`[data-row-id="${fixture.targetId}"] .visuals-cell`);
      await stashed.locator(".stash-entry-text").dragTo(receiving);
      await receiving.getByRole("button", { name: "Attach to words" }).waitFor();
      await expect.poll(async () => {
        const after = await saved();
        return after.document.activeDraft.blocks.find((block) => block.id === fixture.targetId);
      }).toMatchObject({ unattachedVisuals: [{ payload: { payloadId: fixture.movedPayload.payloadId,
        selectedSourceRange: fixture.movedPayload.selectedSourceRange } }] });
      await page.getByRole("button", { name: "Undo Add Stash visual" }).click();
      await expect.poll(async () => (await saved()).document.stash).toEqual(staged.document.stash);
      expect(await stashed.isVisible()).toBe(true);
    } finally { await page.close(); }
  }, 50_000);

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "#691 moves a Stash visual onto exact words atomically at $width x $height", async (viewport) => {
      const origin = `http://127.0.0.1:${config.port}`;
      const page = await context.newPage();
      try {
        await page.setViewportSize(viewport);
        const projectId = await createProject(page, origin, "Exact Stash drop");
        const fixture = draggableVisualFixture(projectId);
        await saveDocumentFixture(page, projectId, fixture.document);
        await page.reload();
        const load = async () => (await appRequest(page, `/authoring/projects/${projectId}/document`)).body as SavedDocument;
        const source = page.locator(`[data-slot-id="${fixture.movedSlotId}"].visual-card`);
        await source.waitFor();
        await page.getByRole("button", { name: "Stash", exact: true }).click();
        await source.dragTo(page.locator('[data-stash-drop-section=""]'));
        const stashed = page.locator('#stash-panel [data-stash-kind="clip"]');
        await stashed.waitFor();
        await expect.poll(async () => (await load()).document.stash?.flatMap((bundle) => bundle.rows).length).toBe(1);
        // Start from the persisted Stash state, not a preceding operation's
        // asynchronous projection redraw or Undo history.
        await expect.poll(() => page.locator("#save-status").textContent()).toMatch(/^Saved/);
        await page.reload();
        await page.locator(`[data-row-id="${fixture.targetId}"] [data-narration-editor]`).waitFor();
        if (!await stashed.isVisible()) await page.getByRole("button", { name: "Stash", exact: true }).click();
        await stashed.waitFor();
        const before = await load();
        const row = page.locator(`[data-row-id="${fixture.targetId}"]`);
        const editor = row.locator("[data-narration-editor]");
        const initial = before.document.activeDraft.blocks.find((item) => item.id === fixture.targetId);
        if (initial?.type !== "narration") throw new Error("missing receiving row");
        const select = async () => {
          await selectText(editor, initial.tokens[1]!.startOffset, initial.tokens[3]!.endOffset);
          await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("two three four");
          return textCharacterPosition(editor, initial.tokens[2]!.startOffset + 1);
        };
        await page.evaluate(() => {
          const observations: string[] = [];
          for (const name of ["dragstart", "dragover"]) document.addEventListener(name, () => {
            const overlay = document.querySelector("[data-selected-drop-state]");
            const fragment = overlay?.querySelector(".narration-selected-drop-fragment");
            if (!overlay || !fragment) return;
            const observation = [overlay.getAttribute("data-selected-drop-state"),
              getComputedStyle(fragment).borderTopStyle, overlay.textContent].join("|");
            if (!observations.includes(observation)) observations.push(observation);
            document.documentElement.dataset.stashDragObservations = JSON.stringify(observations);
          }, name === "dragover");
        });
        let refuse = true;
        let firstCalls = 0;
        let secondCalls = 0;
        let intermediate: SavedDocument | undefined;
        await page.route("**/authoring/command", async (route) => {
          const body = route.request().postDataJSON() as { command: { kind: string } };
          if (body.command.kind === "insert_stash_visual") firstCalls++;
          if (body.command.kind !== "attach_visual_to_words") return route.continue();
          secondCalls++;
          expect(body.command).toMatchObject({ startTokenId: initial.tokens[1]!.id, endTokenId: initial.tokens[3]!.id });
          // The first transform must not have been saved or rendered.
          intermediate = await load();
          expect(await stashed.isVisible()).toBe(true);
          if (refuse) return route.fulfill({ status: 400, json: { ok: false, diagnostics: [{ message: "Synthetic second-stage refusal" }] } });
          return route.continue();
        });
        await stashed.locator(".stash-entry-text").dragTo(editor, { targetPosition: await select() });
        await expect.poll(() => secondCalls).toBe(1);
        await expect.poll(() => page.locator("[data-stash-status]").textContent()).toContain("could not be attached");
        expect(firstCalls).toBe(1);
        expect(intermediate).toEqual(before);
        expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
        expect(await load()).toEqual(before);
        expect(await stashed.isVisible()).toBe(true);
        // Cancel and stale editor attempts do not dispatch a transform.
        for (const stale of [false, true]) {
          const position = await select();
          await stashed.locator(".stash-entry-text").evaluate((node, { rowId, position, stale }) => {
            const editor = document.querySelector(`[data-row-id="${rowId}"] [data-narration-editor]`)!;
            const bounds = editor.getBoundingClientRect();
            const transfer = new DataTransfer();
            const drag = (target: Element, type: string) => target.dispatchEvent(new DragEvent(type, {
              bubbles: true, cancelable: true, dataTransfer: transfer,
              clientX: bounds.left + position.x, clientY: bounds.top + position.y,
            }));
            node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
            drag(node, "dragstart");
            drag(editor, "dragover");
            if (stale) {
              const original = editor.textContent;
              editor.textContent = original + " changed";
              drag(editor, "drop");
              editor.textContent = original;
            }
            drag(node, "dragend");
          }, { rowId: fixture.targetId, position, stale });
          expect(await load()).toEqual(before);
          expect(firstCalls).toBe(1);
          expect(secondCalls).toBe(1);
        }
        refuse = false;
        await stashed.locator(".stash-entry-text").dragTo(editor, { targetPosition: await select() });
        await expect.poll(() => secondCalls).toBe(2);
        await expect.poll(async () => (await load()).document.stash?.flatMap((bundle) => bundle.rows).length ?? 0).toBe(0);
        const after = await load();
        expect(after.revision).toBe(before.revision + 1);
        expect(firstCalls).toBe(2);
        expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add Stash visual"]);
        const observations: unknown = JSON.parse(await page.locator("html").getAttribute("data-stash-drag-observations") ?? "[]");
        expect(observations).toContain("available|dashed|");
        expect(observations).toContain("active|solid|Attach to “two three four” · exactly these words");
        await expect.poll(() => page.locator("[data-selected-drop-state]").count()).toBe(0);
        const receiving = after.document.activeDraft.blocks.find((item) => item.id === fixture.targetId);
        if (receiving?.type !== "narration") throw new Error("missing placed row");
        expect(receiving.text).toBe(initial.text);
        const slot = receiving.primaryVisualSequence?.slots.find((item) => item.kind === "content" &&
          item.payload.kind === "visual" && item.payload.payloadId === fixture.movedPayload.payloadId);
        if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("missing attached Stash slot");
        expect(slot.payload.selectedSourceRange).toEqual(fixture.movedPayload.selectedSourceRange);
        expect(projectPrimarySequenceV2(after.document).rows.find((item) => item.blockId === receiving.id)
          ?.brackets.find((item) => item.slotId === slot.id)).toMatchObject({ startTokenIndex: 1, endTokenIndexExclusive: 4 });
        await page.getByRole("button", { name: "Undo Add Stash visual", exact: true }).click();
        await expect.poll(async () => (await load()).document.stash).toEqual(before.document.stash);
        expect((await load()).document.activeDraft).toEqual(before.document.activeDraft);
        await expect.poll(() => page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
        await stashed.waitFor();
        await expect.poll(() => page.locator("#save-status").textContent()).toMatch(/^Saved/);
        await select();
        await stashed.locator(".stash-entry-text").dragTo(row.locator(".visuals-cell"));
        await expect.poll(async () => (await narrationRowFromApi(page, projectId, fixture.targetId))?.unattachedVisuals?.some(
          (item) => item.payload.kind === "visual" && item.payload.payloadId === fixture.movedPayload.payloadId)).toBe(true);
      } finally { await page.close(); }
    }, 90_000);

  it("#616 keeps the pending order when the saved head changes during acceptance", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const other = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Sorting save race");
      const fixture = multiNarrationDocumentFixture(projectId, ["First words", "Second words"]);
      await saveDocumentFixture(page, projectId, fixture.document);
      await page.reload();
      await page.getByRole("button", { name: "Sort rows", exact: true }).click();
      await page.getByRole("button", { name: "Move Second words up" }).click();
      await expect.poll(() => page.locator("#sorting-accept").isEnabled()).toBe(true);
      const path = `/authoring/projects/${projectId}/document`;
      await other.goto(`${origin}/classic?project=${projectId}`);
      const baseline = (await appRequest(other, path)).body as SavedDocument;
      let competingStatus = 0;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() === "PUT") {
          const result = await appRequest(other, path, "PUT", {
            expectedRevision: baseline.revision, clientMutationId: randomUUID(),
            document: { ...baseline.document, title: "Saved elsewhere while accepting" },
          });
          competingStatus = result.status;
        }
        await route.continue();
      });
      await page.getByRole("button", { name: "Accept", exact: true }).click();
      await expect.poll(() => page.locator("#sorting-status").textContent()).toContain("saved script changed");
      expect(competingStatus).toBe(200);
      const saved = (await appRequest(other, path)).body as SavedDocument;
      expect(saved.document.title).toBe("Saved elsewhere while accepting");
      expect(saved.document.activeDraft.blocks).toEqual(baseline.document.activeDraft.blocks);
      expect(await page.locator("[data-sorting-row-id]").first().getAttribute("data-sorting-row-id")).toBe(fixture.rowIds[1]);
      page.once("dialog", async (dialog) => await dialog.accept());
      await page.getByRole("button", { name: "Discard all" }).click();
    } finally {
      await other.close();
      await page.close();
    }
  });

  it.each([
    { width: 1280, height: 800, outcome: "all", keepsEdits: true, keepsOrder: true },
    { width: 1024, height: 768, outcome: "edits_only", keepsEdits: true, keepsOrder: false },
    { width: 1280, height: 800, outcome: "sorting_only", keepsEdits: false, keepsOrder: true },
    { width: 1024, height: 768, outcome: "discard", keepsEdits: false, keepsOrder: false },
  ])("#616 saves $outcome with a pending preview at $width × $height", async ({
    width, height, outcome, keepsEdits, keepsOrder,
  }) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    try {
      await page.setViewportSize({ width, height });
      const projectId = await createProject(page, origin, "Editable Sorting");
      const fixture = draggableVisualFixture(projectId);
      const target = fixture.document.activeDraft.blocks.find((row) => row.id === fixture.targetId);
      if (target?.type !== "narration") throw new Error("The connector test needs a narration row");
      const firstVisual = target.primaryVisualSequence!.slots[0];
      if (firstVisual?.kind !== "content" || firstVisual.payload.kind !== "visual") {
        throw new Error("The connector test needs a visual cue");
      }
      const cue = target.tokens[7]!;
      target.primaryVisualSequence!.slots.push({
        ...structuredClone(firstVisual), id: randomUUID(), relation: { kind: "sequential" },
        payload: { ...firstVisual.payload, payloadId: randomUUID() },
        boundaryBefore: { kind: "spoken_word", anchor: {
          blockId: target.id, tokenId: cue.id, affinity: "before", quotedWord: cue.value, anchorVersion: 1,
        } },
      });
      await saveDocumentFixture(page, projectId, fixture.document);
      const path = `/authoring/projects/${projectId}/document`;
      const saved = async () => (await appRequest(page, path)).body as SavedDocument;
      const baseline = await saved();
      await page.reload();
      await page.getByRole("button", { name: "Sort rows", exact: true }).click();
      const first = page.locator(`[data-sorting-row-id="${fixture.targetId}"]`);
      await first.getByRole("button", { name: /^Expand one two/u }).click();
      const lanes = first.locator("[data-lane]");
      await expect.poll(() => lanes.count()).toBe(3);
      expect(browserErrors).toEqual([]);
      await expect.poll(() => lanes.evaluateAll((items) => {
        const x = items.map((item) => item.querySelector(".sorting-connector__vertical")!.getBoundingClientRect().left);
        return Math.min(x[0]! - x[1]!, x[1]! - x[2]!);
      })).toBeGreaterThan(0);
      await page.getByRole("button", { name: "Stash", exact: true }).click();
      expect(await page.locator("#stash-panel").isVisible()).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const crossing = await lanes.evaluateAll((items) => {
        const routes = items.map((item) => Array.from(item.querySelectorAll("span"), (part) => part.getBoundingClientRect())
          .filter(({ width, height }) => width > 0 && height > 0));
        return routes.some((route, index) => routes.slice(index + 1).some((other) =>
          route.some((part) => other.some((piece) =>
            part.left < piece.right && piece.left < part.right && part.top < piece.bottom && piece.top < part.bottom))));
      });
      expect(crossing).toBe(false);
      await page.locator("[data-stash-close]").click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const editor = first.locator("[data-narration-editor]");
      await editor.press("End");
      await editor.press("!");
      await expect.poll(async () => await page.locator("#sorting-accept").isEnabled()).toBe(true);
      // Trial Undo leaves both the working row and the saved document at the original content.
      await page.getByRole("button", { name: "Undo trial action" }).click();
      await expect.poll(() => editor.textContent()).toBe("one two three four five six seven eight nine ten");
      await editor.press("End");
      await editor.press("!");
      await expect.poll(async () => await page.locator("#sorting-accept").isEnabled()).toBe(true);
      await page.getByRole("button", { name: /^Move footage leaves this row.* up$/u }).click();
      const order = () => page.locator("#script-rows .script-row").evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-row-id")));
      await expect.poll(async () => (await order())[0]).toBe(fixture.sourceId);
      await page.getByRole("button", { name: "← Back to script" }).click();
      expect((await order())[0]).toBe(fixture.sourceId);
      expect(await page.locator("#script-rows [contenteditable]").count()).toBe(0);
      expect(await saved()).toEqual(baseline);
      await page.locator("#open-stash").click();
      expect(await page.locator("#stash-panel").isVisible()).toBe(true);
      expect(await page.locator("[data-stash-form]").isVisible()).toBe(false);
      await page.locator("[data-stash-close]").click();
      if (outcome === "discard") {
        page.once("dialog", async (dialog) => await dialog.accept());
        await page.getByRole("button", { name: "Discard all" }).click();
      } else if (outcome === "all") {
        await page.getByRole("button", { name: "Accept", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Acceptance options" }).click();
        await page.getByRole("button", { name: outcome === "edits_only"
          ? "Keep edits, undo sorting" : "Keep sorting, undo edits" }).click();
      }
      await page.getByRole("button", { name: "Sort rows", exact: true }).waitFor();
      const accepted = await saved();
      expect(accepted.revision).toBe(baseline.revision + Number(outcome !== "discard"));
      const expectedFirst = keepsOrder ? fixture.sourceId : fixture.targetId;
      expect(accepted.document.activeDraft.blocks[0]?.id).toBe(expectedFirst);
      const authored = accepted.document.activeDraft.blocks.find((block) => block.id === fixture.targetId);
      expect(authored?.type === "narration" && authored.text.includes("!")).toBe(keepsEdits);
      if (outcome === "all") {
        await page.getByRole("button", { name: "Undo Sort rows" }).click();
        await expect.poll(async () => (await saved()).document.activeDraft.blocks)
          .toEqual(baseline.document.activeDraft.blocks);
        await page.reload();
        await page.locator("#script-rows").waitFor();
        expect((await order())[0]).toBe(fixture.targetId);
      } else {
        await page.reload();
        await page.locator("#script-rows").waitFor();
        expect((await order())[0]).toBe(expectedFirst);
      }
    } finally { await page.close(); }
  }, 60_000);

  it("reorders rows by dragging the row handle and restores their order with Undo", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Row reorder project");
    const seeded = multiNarrationDocumentFixture(projectId, ["first row", "second row", "third row"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });
    await waitForNarrationCount(page, projectId, seeded.rowIds.length);

    const sourceRow = page.locator(`[data-row-id="${seeded.rowIds[1]}"]`);
    const targetRow = page.locator(`[data-row-id="${seeded.rowIds[0]}"]`);
    await sourceRow.hover();
    const sourceHandle = sourceRow.locator("[data-row-action-trigger]");
    await sourceHandle.dragTo(targetRow, { targetPosition: { x: 20, y: 2 } });
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.id)).toEqual([
      seeded.rowIds[1], seeded.rowIds[0], seeded.rowIds[2],
    ]);

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.id)).toEqual(seeded.rowIds);
    await page.close();
  }, 90_000);

  it.each([
    ["first", 0, 5, "Onscreen Placeholder", "intentional_placeholder"],
    ["middle", 6, 10, "Need to Find", "unresolved_visual"],
    ["last", 17, 22, "Visual Undefined", "undefined"],
  ])("adds a %s selected-word visual via type menu, one Undo and a saved reload", async (
    _edge, start, end, label, pictureKind,
  ) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, `Add visual ${_edge}`);
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    const source = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
    if (source?.type !== "narration") throw new Error("missing source narration row");
    const originalIds = new Set(source.primaryVisualSequence?.slots.map((slot) => slot.id));
    const added = async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.primaryVisualSequence?.slots
      .filter((slot) => slot.kind === "content" && !originalIds.has(slot.id)) ?? [];

    await selectText(editor, start, end);
    await page.getByRole("button", { name: "Add visual" }).click();
    await expect.poll(() => page.getByRole("menu", { name: "Visual type" }).isVisible()).toBe(true);
    expect(await page.getByRole("menuitem").allTextContents()).toEqual([
      "Onscreen Placeholder", "Need to Find", "Visual Undefined", "Footage…", "Saved Research still…", "Graphic…",
    ]);
    await page.getByRole("menuitem", { name: label }).click();
    await expect.poll(async () => (await added()).length).toBe(1);
    const slot = (await added())[0];
    if (!slot || slot.kind !== "content") throw new Error("Add did not create a content slot");
    if (pictureKind === "undefined") expect(slot.payload.kind).toBe("undefined");
    else expect(slot.payload).toMatchObject({ kind: "visual", pictureKind });
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add visual"]);

    await page.getByRole("button", { name: "Undo Add visual" }).click();
    await expect.poll(async () => (await added()).length).toBe(0);
    await selectText(editor, start, end);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: label }).click();
    await expect.poll(async () => (await added()).length).toBe(1);
    await page.reload();
    await expect.poll(async () => (await added()).length).toBe(1);
    expect(await page.locator(`[data-row-id="${seeded.rowId}"] .visual-card`).count()).toBeGreaterThan(1);
    await page.close();
  }, 90_000);

  it("hides Add on stage-only/collapsed selection; Escape and outside click cancel with no history", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Add visual cancellation");
    const seeded = editableDocumentFixture(projectId, "alpha [quiet] beta");
    const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
    if (row?.type !== "narration") throw new Error("missing stage direction fixture row");
    row.tokens.find((token) => token.value === "quiet")!.spoken = false;
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await selectText(editor, 7, 12);
    await expect.poll(() => page.getByRole("button", { name: "Add visual" }).isVisible()).toBe(false);
    await selectText(editor, 0, 5);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Need to Find" }).press("Escape");
    await expect.poll(() => page.getByRole("menu", { name: "Visual type" }).isVisible()).toBe(false);
    await expect.poll(() => page.getByRole("button", { name: "Add visual" }).evaluate((node) =>
      document.activeElement === node)).toBe(true);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.locator("#script-title").click();
    await expect.poll(() => page.getByRole("menu", { name: "Visual type" }).isVisible()).toBe(false);
    await placeCaret(editor, 3);
    await expect.poll(() => page.getByRole("button", { name: "Add visual" }).isVisible()).toBe(false);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    const stored = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(stored?.primaryVisualSequence?.slots).toEqual(row.primaryVisualSequence?.slots);
    await page.close();
  }, 90_000);

  it("resolves selected token IDs after earlier queued typing instead of using optimistic IDs", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Queued typing before Add visual");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    let slowed = false;
    await page.route("**/authoring/command", async (route) => {
      const input = route.request().postDataJSON() as { command: { kind: string } };
      if (!slowed && input.command.kind === "edit_narration_text") {
        slowed = true;
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      await route.continue();
    });
    await placeCaret(editor, "alpha beta gamma".length);
    await editor.press(" ");
    await editor.type("zeta");
    await selectText(editor, "alpha beta gamma ".length, "alpha beta gamma zeta".length);
    await page.getByRole("button", { name: "Add visual" }).click();
    await page.getByRole("menuitem", { name: "Need to Find" }).click();
    await expect.poll(async () => (await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe("alpha beta gamma zeta");
    await expect.poll(async () => {
      const stored = await narrationRowFromApi(page, projectId, seeded.rowId);
      const appended = stored?.tokens.find((token) => token.value === "zeta");
      return stored?.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.pictureKind === "unresolved_visual" &&
        slot.boundaryBefore.kind === "spoken_word" && slot.boundaryBefore.anchor.tokenId === appended?.id);
    }).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Add visual", "Edit narration"]);
    await page.close();
  }, 90_000);

  it("offers selection structure actions in accepted order for first, last, whole and interior words", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Selection menu availability");
    const seeded = multiNarrationDocumentFixture(projectId, ["previous words", "alpha beta gamma delta", "following words"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    const visible = () => page.locator(`[data-row-id="${seeded.rowIds[1]}"] .narration-editor__actions button:visible`).allTextContents();

    await selectText(editor, 0, "alpha beta".length);
    await expect.poll(visible).toEqual(["Add visual", "Make stage direction", "Split into new row", "Join to previous row", "Stash words"]);
    await selectText(editor, "gamma".length + "alpha beta ".length, "alpha beta gamma delta".length);
    await expect.poll(visible).toEqual(["Add visual", "Make stage direction", "Split into new row", "Join to next row", "Stash words"]);
    await selectText(editor, 0, "alpha beta gamma delta".length);
    await expect.poll(visible).toEqual(["Add visual", "Make stage direction", "Join to previous row", "Join to next row", "Stash words"]);
    await selectText(editor, "alpha ".length, "alpha beta gamma".length);
    await expect.poll(visible).toEqual(["Add visual", "Make stage direction", "Stash words"]);
    await page.close();
  }, 90_000);

  it.each([
    ["first", 0, "alpha beta".length, ["previous words", "alpha beta", "gamma delta", "following words"]],
    ["last", "alpha beta ".length, "alpha beta gamma delta".length, ["previous words", "alpha beta", "gamma delta", "following words"]],
  ])("splits selected %s words with one Undo and focuses the new row", async (_edge, start, end, expected) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Selection split and focus");
    const seeded = multiNarrationDocumentFixture(projectId, ["previous words", "alpha beta gamma delta", "following words"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    await selectText(editor, start, end);
    await page.getByRole("button", { name: "Split into new row" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(expected);
    const rows = await narrationRowsFromApi(page, projectId);
    const newId = rows.find((row) => !seeded.rowIds.includes(row.id))!.id;
    await expect.poll(async () => page.locator(`[data-row-id="${newId}"] [data-narration-editor]`)
      .evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Split selection"]);
    await page.getByRole("button", { name: "Undo Split selection" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
      .toEqual(["previous words", "alpha beta gamma delta", "following words"]);
    await page.close();
  }, 90_000);

  it.each([
    ["previous", 0, "alpha beta".length, ["previous words alpha beta", "gamma delta", "following words"]],
    ["next", "alpha beta ".length, "alpha beta gamma delta".length, ["previous words", "alpha beta", "gamma delta following words"]],
    ["whole", 0, "alpha beta gamma delta".length, ["previous words alpha beta gamma delta", "following words"]],
  ])("joins selected %s words with one Undo", async (direction, start, end, expected) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Selection partial join");
    const seeded = multiNarrationDocumentFixture(projectId, ["previous words", "alpha beta gamma delta", "following words"]);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    await selectText(editor, start, end);
    await page.getByRole("button", { name: `Join to ${direction === "next" ? "next" : "previous"} row` }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text)).toEqual(expected);
    await expect.poll(async () => page.locator(`[data-row-id="${seeded.rowIds[direction === "next" ? 2 : 0]}"] [data-narration-editor]`)
      .evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
    expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Join selected words"]);
    await page.getByRole("button", { name: "Undo Join selected words" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
      .toEqual(["previous words", "alpha beta gamma delta", "following words"]);
    await page.close();
  }, 90_000);

  it("disables a join across a section break with an explanation and leaves Undo untouched", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Cross section selection");
    const seeded = multiNarrationDocumentFixture(projectId, ["before heading", "alpha beta gamma", "after words"]);
    const sectionId = randomUUID();
    seeded.document.activeDraft.blocks.splice(1, 0, {
      type: "section", id: sectionId, orderKey: `section-${sectionId}`, title: "Another section", version: 1,
    });
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowIds[1]}"] [data-narration-editor]`);
    await selectText(editor, 0, "alpha beta".length);
    const join = page.getByRole("button", { name: /Join to previous row/u });
    await expect.poll(async () => join.isVisible()).toBe(true);
    expect(await join.isDisabled()).toBe(true);
    expect(await join.getAttribute("title")).toBe("Rows cannot be joined across a section break.");
    expect(await page.locator("#undo").isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Split into new row" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
      .toEqual(["before heading", "alpha beta", "gamma", "after words"]);
    await page.getByRole("button", { name: "Undo Split selection" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
      .toEqual(["before heading", "alpha beta gamma", "after words"]);
    await page.close();
  }, 90_000);

  it("carries the anchored visual once and keeps stage directions at their start-word boundary", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Visual selection carry");
    const seeded = editableDocumentFixture(projectId, "alpha beta gamma delta echo foxtrot", true);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await selectText(editor, 0, "alpha beta gamma delta echo".length);
    await page.getByRole("button", { name: "Split into new row" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).map((row) => row.text))
      .toEqual(["alpha beta gamma delta echo", "foxtrot"]);
    const rows = await narrationRowsFromApi(page, projectId);
    const anchored = rows.filter((row) => row.primaryVisualSequence?.slots.some((slot) =>
      slot.kind === "content" && slot.boundaryBefore?.kind === "spoken_word" && slot.boundaryBefore.anchor.tokenId === seeded.anchorTokenId));
    expect(anchored).toHaveLength(1);
    expect(anchored[0]?.text).toBe("alpha beta gamma delta echo");
    const visualIds = rows.flatMap((row) => row.primaryVisualSequence?.slots
      .filter((slot) => slot.kind === "content").map((slot) => slot.id) ?? []);
    expect(new Set(visualIds).size).toBe(visualIds.length);
    await page.getByRole("button", { name: "Undo Split selection" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(page, projectId)).length).toBe(1);
    await page.close();

    const stagePage = await context.newPage();
    const stageId = await createProject(stagePage, origin, "Stage selection boundary");
    const stage = multiNarrationDocumentFixture(stageId, ["before row", "alpha [quiet wind] omega", "after row"]);
    const stageRow = stage.document.activeDraft.blocks.find((block) => block.id === stage.rowIds[1]);
    if (!stageRow || stageRow.type !== "narration") throw new Error("missing stage row");
    stageRow.tokens = stageRow.tokens.map((token) => ({ ...token, ...(token.value === "quiet" || token.value === "wind" ? { spoken: false } : {}) }));
    await saveDocumentFixture(stagePage, stageId, stage.document);
    await stagePage.goto(`${origin}/classic?project=${stageId}`);
    const stageEditor = stagePage.locator(`[data-row-id="${stage.rowIds[1]}"] [data-narration-editor]`);
    await selectText(stageEditor, 0, "alpha [quiet".length);
    await stagePage.getByRole("button", { name: "Split into new row" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(stagePage, stageId)).map((row) => row.text))
      .toEqual(["before row", "alpha [quiet wind]", "omega", "after row"]);
    const moved = (await narrationRowsFromApi(stagePage, stageId))[1]!;
    expect(moved.tokens.filter((token) => token.spoken === false).map((token) => token.value)).toEqual(["quiet", "wind"]);
    await stagePage.getByRole("button", { name: "Undo Split selection" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(stagePage, stageId)).length).toBe(3);
    await selectText(stageEditor, "alpha [quiet ".length, "alpha [quiet wind] omega".length);
    await stagePage.getByRole("button", { name: "Split into new row" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(stagePage, stageId)).map((row) => row.text))
      .toEqual(["before row", "alpha [quiet wind]", "omega", "after row"]);
    const unchanged = await narrationRowFromApi(stagePage, stageId, stage.rowIds[1]!);
    expect(unchanged?.text).toBe("alpha [quiet wind]");
    expect(unchanged?.tokens.filter((token) => token.spoken === false).map((token) => token.value)).toEqual(["quiet", "wind"]);
    await stagePage.getByRole("button", { name: "Undo Split selection" }).click();
    await expect.poll(async () => (await narrationRowsFromApi(stagePage, stageId)).length).toBe(3);
    await stagePage.close();
  }, 90_000);

  it("converts a selected narration passage to a stage direction and undoes it", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Stage direction project");
    const initialText = "spoken aside";
    const seeded = editableDocumentFixture(projectId, initialText);
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.waitFor({ state: "visible" });
    await editor.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
      element.ownerDocument.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    const stageButton = page.getByRole("button", { name: /^Make stage direction\b/u });
    await stageButton.waitFor({ state: "visible" });
    await stageButton.click();
    await waitForNarrationText(page, projectId, seeded.rowId, `[${initialText}]`);
    const direction = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(direction?.tokens.every((token) => token.spoken === false)).toBe(true);

    const undo = page.getByRole("button", { name: /^Undo\b/u });
    await undo.waitFor({ state: "visible" });
    expect(await undo.isEnabled()).toBe(true);
    await undo.click();
    await waitForNarrationText(page, projectId, seeded.rowId, initialText);
    const restored = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(restored?.tokens.some((token) => token.spoken === false)).toBe(false);
    await page.close();
  }, 90_000);

  it.each([
    { edge: "closing", offset: 9, word: "voice", first: "say [soft v] now", final: "say [soft voice] now" },
    { edge: "opening", offset: 5, word: "very", first: "say [v soft] now", final: "say [very soft] now" },
  ])("keeps a typed stage-direction edge separator at the $edge bracket", async ({ offset, word, first, final }) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stage direction edge typing");
      const initial = "say [soft] now";
      const seeded = editableDocumentFixture(projectId, initial);
      const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
      if (row?.type !== "narration") throw new Error("missing stage direction fixture row");
      const soft = row.tokens.find((token) => token.value === "soft")!;
      soft.spoken = false;
      await saveDocumentFixture(page, projectId, seeded.document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);

      await placeCaret(editor, offset);
      await page.keyboard.press("Space");
      expect(await editorText(editor)).toBe(initial);
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(initial);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
      await page.keyboard.type(word[0]!);
      await waitForNarrationText(page, projectId, seeded.rowId, first);
      const firstSaved = await narrationRowFromApi(page, projectId, seeded.rowId);
      expect(firstSaved?.tokens.find((token) => token.value === "soft")).toMatchObject({ id: soft.id, spoken: false });
      expect(firstSaved?.tokens.find((token) => token.value === word[0])).toMatchObject({ spoken: false });
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Edit narration"]);
      await page.getByRole("button", { name: "Undo Edit narration" }).click();
      await waitForNarrationText(page, projectId, seeded.rowId, initial);
      await expect.poll(() => editorText(editor)).toBe(initial);

      await placeCaret(editor, offset);
      await page.keyboard.press("Space");
      await page.keyboard.type(word, { delay: 0 });
      await waitForNarrationText(page, projectId, seeded.rowId, final);
      expect(await editorText(editor)).toBe(final);
      const saved = await narrationRowFromApi(page, projectId, seeded.rowId);
      expect(saved?.tokens.find((token) => token.value === "soft")).toMatchObject({ id: soft.id, spoken: false });
      expect(saved?.tokens.find((token) => token.value === word)).toMatchObject({ spoken: false });
      expect(saved?.tokens.filter((token) => token.spoken === false).map((token) => token.value))
        .toEqual(offset === 5 ? [word, "soft"] : ["soft", word]);
    } finally {
      await page.close();
    }
  }, 90_000);

  it.each(["caret", "blur", "undo"])("drops a pending stage-direction edge separator on %s", async (cancel) => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Cancel stage direction edge typing");
      const initial = "say [soft] now";
      const seeded = editableDocumentFixture(projectId, initial);
      const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
      if (row?.type !== "narration") throw new Error("missing stage direction fixture row");
      row.tokens.find((token) => token.value === "soft")!.spoken = false;
      await saveDocumentFixture(page, projectId, seeded.document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      await placeCaret(editor, 9);
      await page.keyboard.press("Space");
      if (cancel === "caret") {
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowRight");
      } else if (cancel === "blur") {
        await page.locator("#script-title").click();
        await placeCaret(editor, 9);
      } else {
        await page.keyboard.press("Control+z");
      }
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(initial);
      expect(await page.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
      await page.keyboard.type("v");
      await waitForNarrationText(page, projectId, seeded.rowId, "say [softv] now");
    } finally {
      await page.close();
    }
  }, 90_000);

  it("commits a pending stage-direction edge separator with IME composition", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    try {
      const projectId = await createProject(page, origin, "Stage direction edge composition");
      const initial = "say [soft] now";
      const seeded = editableDocumentFixture(projectId, initial);
      const row = seeded.document.activeDraft.blocks.find((item) => item.id === seeded.rowId);
      if (row?.type !== "narration") throw new Error("missing stage direction fixture row");
      const soft = row.tokens.find((token) => token.value === "soft")!;
      soft.spoken = false;
      await saveDocumentFixture(page, projectId, seeded.document);
      await page.goto(`${origin}/classic?project=${projectId}`);
      const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
      await placeCaret(editor, 5);
      await page.keyboard.press("Space");
      await editor.evaluate((element) => {
        element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
        element.textContent = "say [東京soft] now";
        element.dispatchEvent(new InputEvent("input", {
          bubbles: true, inputType: "insertCompositionText", data: "東京", isComposing: true,
        }));
      });
      expect((await narrationRowFromApi(page, projectId, seeded.rowId))?.text).toBe(initial);
      await editor.evaluate((element) => {
        element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "東京" }));
      });
      await waitForNarrationText(page, projectId, seeded.rowId, "say [東京 soft] now");
      await page.keyboard.type("!");
      await waitForNarrationText(page, projectId, seeded.rowId, "say [東京! soft] now");
      const saved = await narrationRowFromApi(page, projectId, seeded.rowId);
      expect(saved?.tokens.find((token) => token.value === "soft")).toMatchObject({ id: soft.id, spoken: false });
      expect(saved?.tokens.find((token) => token.value === "東京!")).toMatchObject({ spoken: false });
    } finally {
      await page.close();
    }
  }, 90_000);

  it("types a bracketed cue into an empty row, then classifies its selected cue as a stage direction", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Empty bracketed cue project");
    const seeded = editableDocumentFixture(projectId, "existing row");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const addRow = page.getByRole("button", { name: "Add row" }).last();
    await addRow.scrollIntoViewIfNeeded();
    await addRow.hover();
    await addRow.click();
    await waitForNarrationCount(page, projectId, 2);
    const rows = await narrationRowsFromApi(page, projectId);
    const emptyRowId = rows.find((row) => row.id !== seeded.rowId)?.id;
    expect(emptyRowId).toBeTruthy();
    if (!emptyRowId) return;

    const row = page.locator(`[data-row-id="${emptyRowId}"]`);
    const editor = row.locator("[data-narration-editor]");
    await editor.waitFor({ state: "visible" });
    await editor.click();
    let typed = "";
    for (const character of ["[", "c", "u", "e", "]"]) {
      await page.keyboard.type(character);
      typed += character;
      await waitForNarrationText(page, projectId, emptyRowId, typed);
    }
    expect(await editorText(editor)).toBe("[cue]");

    await editor.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      const range = element.ownerDocument.createRange();
      const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      let cursor = 0;
      const point = (wanted: number) => {
        while (node && wanted > cursor + (node.textContent?.length ?? 0)) {
          cursor += node.textContent?.length ?? 0;
          node = walker.nextNode();
        }
        if (!node) throw new Error("cue selection exceeded rendered editor text");
        return { node, offset: wanted - cursor };
      };
      const start = point(1);
      const end = point(4);
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      selection?.removeAllRanges();
      selection?.addRange(range);
      element.ownerDocument.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    const stageButton = page.getByRole("button", { name: /^Make stage direction\b/u });
    await stageButton.waitFor({ state: "visible" });
    await stageButton.click();
    await waitForNarrationText(page, projectId, emptyRowId, "[cue]");
    const classified = await narrationRowFromApi(page, projectId, emptyRowId);
    expect(classified?.tokens.map((token) => [token.value, token.spoken])).toEqual([["cue", false]]);
    await expect.poll(async () => await editor.locator(".narration-token--direction").allTextContents()).toEqual(["cue"]);
    await page.close();
  }, 90_000);

  it("uses text/plain dataTransfer for native replacement input", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Native replacement project");
    const seeded = editableDocumentFixture(projectId, "replace this passage");
    await saveDocumentFixture(page, projectId, seeded.document);
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("#script-rows").waitFor({ state: "visible" });

    const editor = page.locator(`[data-row-id="${seeded.rowId}"] [data-narration-editor]`);
    await editor.waitFor({ state: "visible" });
    await editor.click();
    await editor.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", "native replacement");
      const event = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertReplacementText",
        data: null,
      });
      Object.defineProperty(event, "dataTransfer", { configurable: true, value: dataTransfer });
      element.dispatchEvent(event);
      if (!event.defaultPrevented) throw new Error("native replacement was not intercepted");
    });
    await waitForNarrationText(page, projectId, seeded.rowId, "native replacement");
    const saved = await narrationRowFromApi(page, projectId, seeded.rowId);
    expect(saved?.tokens.map((token) => token.value)).toEqual(["native", "replacement"]);
    expect(await editorText(editor)).toBe("native replacement");
    await page.close();
  }, 90_000);
});
