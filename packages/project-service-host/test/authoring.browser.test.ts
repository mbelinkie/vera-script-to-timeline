import { captureFixture } from "./youtube-presentation-capture-fixture.js";
import { pins as presentationPins } from "./youtube-presentation-fixture.js";
import { execFile as execFileCallback } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { promisify } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { applyVisualSequenceEditV2, createResearchClipOccurrenceV2, evaluateYouTubePresentation } from "@vera/contracts/authoring-v2";
import { matchingResearchCutTranscript, ResearchReadError, type ResearchAudioChoice, type ResearchAudioRole } from "@vera/contracts/research-clip-client";
import { sourceDurationV2 } from "@vera/contracts/compiler-core-v2";
import type { SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import { researchCandidate, researchId } from "../../contracts/test/issue-367-fixture.js";
import type { CompilerDependenciesV2, ScriptDocumentV2 } from "@vera/contracts/v2";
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
  // From the home page, so the fixture can save its script before an editor opens it.
  await page.goto(origin);
  const projectId = randomUUID();
  const created = await appRequest(page, "/authoring/projects", "POST", { projectId, title, clientRequestId: randomUUID(),
    document: { schemaVersion: "script-document/v2", id: randomUUID(), projectId, title,
      activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
      liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}` } });
  if (created.status >= 300) throw new Error(`new project refused: ${created.status}`);
  return projectId;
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
  const researchProjects = [{ id: loggedClip.projectId, name: "Browser test catalog" }];
  let researchClips = [loggedClip];
  let researchMedia: ResearchMediaConfig | undefined;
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
        musicSelections: () => Promise.resolve({ music: [], nextOffset: null }),
        musicSelection: () => Promise.reject(new ResearchReadError(404, "Music unavailable.")),
        musicPlayback: () => audioPlacementWav ? Promise.resolve(audioPlacementWav) :
          Promise.reject(new ResearchReadError(404, "Music unavailable.")),
        audioSelections: (projectId, offset) => {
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
          const choice = audioFixtures.find(({ selection }) => selection.researchProjectId === projectId &&
            selection.itemId === itemId && selection.itemVersion === expectedVersion);
          const wav = audioPlacementWav;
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

  it("DF-65 creates and reopens a saved script at the rebuilt root, and from an old link", async () => {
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
      // Home may paint before its module loads. Until it has, neither button may accept a press.
      let releaseHome = () => {};
      const homeHeld = new Promise<void>((resolve) => { releaseHome = resolve; });
      const homeModule = (url: URL) => url.pathname === "/home.js";
      await page.route(homeModule, async (route) => { await homeHeld; await route.continue(); });
      try {
        await page.locator("[data-vera-home]").click();
        await page.locator("#home-view").waitFor({ state: "visible" });
        expect(await page.locator("#open-project-form button[type=submit]").isDisabled()).toBe(true);
        expect(await page.locator("#new-project-form button[type=submit]").isDisabled()).toBe(true);
      } finally { releaseHome(); }
      await expect.poll(() => page.locator("#open-script-link").inputValue()).toBe(projectId);
      await page.unroute(homeModule);
      await page.locator("#open-project-form button[type=submit]").click();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      // #2147: a link to the old editor opens the script here.
      await page.goto(`${origin}/classic?project=${projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(page.url()).toBe(`${origin}/?project=${projectId}`);
      expect(await page.locator("[data-prose]").first().innerText()).toBe("Saved at the rebuilt address");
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
      await page.goto(origin);
      const eyebrow = page.locator("#home-view .eyebrow");
      await eyebrow.waitFor({ state: "visible" });
      expect(await eyebrow.innerText()).toBe("VERA · AUTHORING");
      expect(await page.title()).toBe("VERA Authoring");
      const title = "Naming fixture", projectId = await createProject(page, origin, title);
      await page.goto(`${origin}/?project=${projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await page.title()).toBe(`${title} · VERA Authoring`);
      await page.locator("[data-vera-home]").click();
      await eyebrow.waitFor({ state: "visible" });
      expect(await page.title()).toBe("VERA Authoring");
    } finally { await page.close(); }
  }, 90_000);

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
      row(boundHead).payload.audioPolicy = "full";
      await saveDocumentFixture(page, projectId, boundHead.document);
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

  it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
    "finds older Research footage after 500 clips at $width x $height",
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
        // The Library keeps hidden card nodes; check its exact visible badge, identity and search.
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
      } finally {
        researchClips = previousClips;
        await page.close();
      }
    }, 90_000);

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

  it("#1963 draws a run of words set to Tight as Wide, Tight, Wide cards", async () => {
    const origin = `http://127.0.0.1:${config.port}`;
    const page = await context.newPage();
    const projectId = await createProject(page, origin, "Wide and Tight in one passage");
    const seeded = onCameraDocumentFixture(projectId, "after-still");
    const row = seeded.document.activeDraft.blocks.find((block) => block.id === seeded.rowId);
    if (row?.type !== "narration") throw new Error("missing row");
    // The passage is words three to eight; the run is words five and six.
    const framed = applyVisualSequenceEditV2(seeded.document, row.primaryVisualSequence!.version, {
      kind: "set_on_camera_framing_range", blockId: row.id,
      startTokenId: row.tokens[5]!.id, endTokenId: row.tokens[6]!.id, framing: "tight" });
    expect(framed.ok, JSON.stringify(framed.diagnostics)).toBe(true);
    await saveDocumentFixture(page, projectId, framed.document);
    await page.goto(`${origin}/next/?project=${projectId}`);
    await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
    const drawn = page.locator(`[data-z20-block="${seeded.rowId}"] [data-z30-card]`);
    expect(await drawn.evaluateAll((nodes) => nodes.map((node) =>
      [node.getAttribute("data-z30-framing"), node.getAttribute("data-next-card-start"), node.getAttribute("data-z30-end")])))
      .toEqual([["wide", "3", "5"], ["tight", "5", "7"], ["wide", "7", "9"]]);
    if (process.env.VERA_DESIGN_EVIDENCE_DIR) {
      await page.locator(`[data-z20-block="${seeded.rowId}"]`).screenshot({ path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, "1963-wide-tight-wide.png") });
    }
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
        await page.goto(`${origin}/next/?project=${crowdProject}`);
        await expect.poll(() => page.locator(".z23-sound-crowd").allTextContents()).toEqual([told]);
        if (process.env.VERA_SOUND_SHOTS) await page.screenshot({ path: `${process.env.VERA_SOUND_SHOTS}/crowd-${viewport.width}.png` });
      } finally { await page.close(); }
    }, 90_000);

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

});
