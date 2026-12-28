import { createHash } from "node:crypto";

import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";

import prompterExportSchema from "../../../contracts/prompter-export-v1.schema.json" with {
  type: "json",
};
import scriptDocumentSchema from "../../../contracts/script-document-v1.schema.json" with {
  type: "json",
};
import type {
  NarrationAnnotation,
  NarrationBlock,
  PerformanceBeat,
  PrompterExportV1,
  ScriptDocumentV1,
  TextAnchorRange,
} from "./generated/contracts.js";
import type { ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { projectPrimarySequenceV2, validateScriptDocumentV2 } from "./authoring-v2.js";
import { UNREADABLE_DOCUMENT_CODES_V2 } from "./authoring-v2-rows.js";
import { readPrompterRow, type PrompterRowReading } from "./prompter-rows.js";
import {
  briefCameraCues,
  escapeCueText,
  renderPrompterText,
  type PrompterCamera,
  type PrompterItem,
  type PrompterSpokenItem,
} from "./prompter-text.js";
import { isSentenceEnd, textStart } from "./sentence-end.js";
import {
  type ValidationDiagnostic,
  validateScriptDocument,
} from "./script-validator.ts";

export type PrompterExportSettings = PrompterExportV1["settings"];

/** Something in the script the text had to work around. It never stops the export. */
export interface PrompterWarning {
  code:
    | "PROMPTER_HOST_VISIBILITY_UNRESOLVED"
    | "PROMPTER_WORDS_UNREADABLE"
    | "PROMPTER_DIRECTION_UNCLEAR"
    | "PROMPTER_NOTE_SKIPPED"
    | "PROMPTER_BEATS_REBUILT";
  message: string;
  jsonPath: string;
  blockId: string;
  entityId?: string;
  /** The words with no camera choice, for naming the passage and linking to it. */
  passage?: { startTokenId: string; endTokenId: string; text: string };
}

export type PrompterExportResult =
  | { ok: false; diagnostics: ValidationDiagnostic[] }
  | {
      ok: true;
      text: string;
      sidecar: PrompterExportV1;
      sidecarJson: string;
      sidecarSha256: string;
      /** In script order. Empty when nothing had to be worked around. */
      warnings: PrompterWarning[];
    };

interface ResolvedRange {
  start: number;
  end: number;
}

interface ResolvedAnnotation extends ResolvedRange {
  annotation: NarrationAnnotation;
}

interface ResolvedBeat extends ResolvedRange {
  id: string;
}

interface BlockPlan {
  block: PrompterNarration;
  blockIndex: number;
  reading: PrompterRowReading;
  states: PrompterCamera[];
  annotations: ResolvedAnnotation[];
  beats: ResolvedBeat[];
  navigationCues: string[];
  /** Sections whose label is not already on a direction above this row. */
  labelSections: string[];
}

interface DirectionPlan {
  direction: string;
  labelSections: string[];
}

interface ScriptPlan {
  rows: Array<BlockPlan | DirectionPlan>;
  warnings: PrompterWarning[];
}

type PrompterNarration = Pick<
  NarrationBlock,
  "id" | "text" | "annotations" | "performanceBeats"
> & { tokens: NarrationBlock["tokens"][number][] };

interface SourceDocumentIdentity {
  id: string;
  projectId: string;
  liveHeadSequence: number;
  liveContentHash: string;
}

const SETTING_NAMES = ["includeSectionNavigation", "includeBeatNumbers", "includeNonSpokenAnnotations", "simplifyCameraChanges"];

export function isPrompterExportSettings(settings: unknown): settings is PrompterExportSettings {
  return settings !== null && typeof settings === "object" && !Array.isArray(settings) &&
    "includeSectionNavigation" in settings && typeof settings.includeSectionNavigation === "boolean" &&
    "includeBeatNumbers" in settings && typeof settings.includeBeatNumbers === "boolean" &&
    Object.entries(settings).every(([key, value]) =>
      SETTING_NAMES.includes(key) && (typeof value === "boolean" || value === undefined));
}
/** A v1 script whose identities clash cannot be read; its other problems are worked around. */
const UNREADABLE_DOCUMENT_CODE_V1 = /^SCHEMA_INVALID$|_ID_DUPLICATE$/u;

const DERIVED_BEAT_NAMESPACE = "a540f252-f01d-5f07-b6a4-88d6f8a02a58";

const ajv = new Ajv2020({ allErrors: true, strict: true });
formatsModule.default.default(ajv);
ajv.addSchema(scriptDocumentSchema);
const validatePrompterSidecar = ajv.compile<PrompterExportV1>(
  prompterExportSchema,
);

/**
 * Create deterministic prompter text and its canonical sidecar without I/O or
 * source-document mutation.
 */
export function exportPrompter(
  input: unknown,
  settings: PrompterExportSettings,
): PrompterExportResult {
  if (!isPrompterExportSettings(settings)) {
    return {
      ok: false,
      diagnostics: [
        {
          code: "PROMPTER_SETTINGS_INVALID",
          message: "Prompter settings require boolean includeSectionNavigation and includeBeatNumbers values.",
          jsonPath: "/settings",
        },
      ],
    };
  }

  if (isV2Document(input)) {
    const { diagnostics } = validateScriptDocumentV2(input);
    const unreadable = diagnostics.filter(({ code }) => UNREADABLE_DOCUMENT_CODES_V2.includes(code));
    if (unreadable.length > 0) return { ok: false, diagnostics: unreadable };
    return createExport(input, planScript(input, camerasV2(input), diagnostics, settings), settings);
  }

  const { diagnostics } = validateScriptDocument(input);
  const unreadable = diagnostics.filter(({ code }) => UNREADABLE_DOCUMENT_CODE_V1.test(code));
  if (unreadable.length > 0) return { ok: false, diagnostics: unreadable };
  const document = input as ScriptDocumentV1;
  if (!Number.isSafeInteger(document.liveHeadSequence)) {
    return { ok: false, diagnostics: [{
      code: "PROMPTER_REVISION_INVALID",
      message: "The frozen live-head sequence must be an exactly representable integer.",
      jsonPath: "/liveHeadSequence",
    }] };
  }
  return createExport(document, planScript(document, camerasV1(document, diagnostics), diagnostics, settings), settings);
}

function createExport(
  document: SourceDocumentIdentity,
  { rows, warnings }: ScriptPlan,
  settings: PrompterExportSettings,
): PrompterExportResult {
  const plans = rows.filter((row): row is BlockPlan => !("direction" in row));
  const includeAnnotations = settings.includeNonSpokenAnnotations !== false;
  const identityDiagnostics: ValidationDiagnostic[] = [];
  const seenIds = new Set<string>();
  for (const plan of plans) {
    for (const [index, beat] of plan.beats.entries()) {
      const id = beat.id.toLowerCase();
      if (seenIds.has(id)) identityDiagnostics.push({
        code: "PERFORMANCE_BEAT_ID_DUPLICATE",
        message: "Explicit and derived performance beats must have distinct UUID identities.",
        jsonPath: `/activeDraft/blocks/${plan.blockIndex}/performanceBeats/${index}`,
        blockId: plan.block.id, entityId: beat.id, entityKind: "performance_beat",
      });
      seenIds.add(id);
    }
  }
  if (identityDiagnostics.length > 0) return { ok: false, diagnostics: identityDiagnostics };
  const text = renderPrompterText(
    rows.map((row): PrompterItem => "direction" in row
      ? { kind: "direction", sections: row.labelSections, text: row.direction }
      : prompterSpokenItem(row, includeAnnotations, settings.simplifyCameraChanges)),
    settings.includeBeatNumbers,
  );
  const { simplifyCameraChanges, ...legacySettings } = settings;
  const sidecar: PrompterExportV1 = {
    schemaVersion: "prompter-export/v1",
    sourceDocument: {
      documentId: document.id,
      projectId: document.projectId,
      liveHeadSequence: document.liveHeadSequence,
      contentHash: document.liveContentHash,
    },
    settings: simplifyCameraChanges === true ? { ...legacySettings, simplifyCameraChanges } : legacySettings,
    textSha256: sha256(text),
    beats: plans.flatMap((plan) => sidecarBeats(plan, includeAnnotations)),
  };
  if (!validatePrompterSidecar(sidecar)) {
    throw new Error(
      `Generated prompter sidecar failed its contract: ${JSON.stringify(validatePrompterSidecar.errors ?? [])}`,
    );
  }
  const sidecarJson = canonicalJson(sidecar);
  return {
    ok: true,
    text,
    sidecar,
    sidecarJson,
    sidecarSha256: sha256(sidecarJson),
    warnings,
  };
}

function planScript(
  document: ScriptDocumentV1 | ScriptDocumentV2,
  cameras: ReadonlyMap<string, PrompterCamera[]>,
  diagnostics: readonly (ValidationDiagnostic & { severity?: "error" | "warning" })[],
  settings: PrompterExportSettings,
): ScriptPlan {
  const rows: ScriptPlan["rows"] = [];
  const warnings: PrompterWarning[] = [];
  const includeAnnotations = settings.includeNonSpokenAnnotations !== false;
  let pendingSections: string[] = [];
  let labelSections: string[] = [];
  // A note on words with no camera choice is still on the right words.
  const isStale = (path: string): boolean => diagnostics.some(({ code, jsonPath, severity }) =>
    severity !== "warning" && code !== "ANNOTATION_HOST_VISIBILITY_INVALID" && (jsonPath === path || jsonPath.startsWith(`${path}/`)));
  const addDirection = (direction: string): void => {
    if (!includeAnnotations || direction.trim() === "") return;
    rows.push({ direction, labelSections });
    labelSections = [];
  };

  for (const [blockIndex, block] of document.activeDraft.blocks.entries()) {
    if (block.type === "section") {
      pendingSections.push(block.title);
      if (settings.includeSectionNavigation) labelSections.push(block.title);
      continue;
    }
    if (block.type === "direction") addDirection(block.text);
    if (block.type !== "narration" || block.state !== "active") continue;
    if ("plainDirection" in block && block.plainDirection === true) {
      addDirection(block.text);
      continue;
    }

    const path = `/activeDraft/blocks/${blockIndex}`;
    const warn = (code: PrompterWarning["code"], message: string, jsonPath: string, extra: Partial<PrompterWarning> = {}): void => {
      warnings.push({ code, message, jsonPath, blockId: block.id, ...extra });
    };
    const reading = readPrompterRow(block);
    if (!reading.directionsClear) {
      warn("PROMPTER_DIRECTION_UNCLEAR",
        "Some words are marked as a stage direction without a complete pair of brackets. They are shown as a direction and not as spoken words.",
        `${path}/tokens`);
    }
    if (reading.spoken.tokens.length === 0) {
      // A row that is only directions has nothing to record, so it stays out of the companion data.
      reading.directions.forEach(({ start, end }) => addDirection(reading.text.slice(start, end)));
      continue;
    }

    const narration: PrompterNarration = { ...block, ...reading.spoken };
    const known = cameras.get(block.id);
    const states = reading.wordsReadable && known?.length === narration.tokens.length
      ? known
      : narration.tokens.map((): PrompterCamera => "unresolved");
    if (!reading.wordsReadable) {
      warn("PROMPTER_WORDS_UNREADABLE",
        "This row’s saved word positions don’t match its text, so the row is shown as written and labeled OC (on camera) for safety.",
        `${path}/tokens`);
    } else {
      for (const { start, end } of unresolvedPassages(states)) {
        const first = narration.tokens[start]!;
        const last = narration.tokens[end - 1]!;
        const text = narration.text.slice(first.startOffset, last.endOffset);
        warn("PROMPTER_HOST_VISIBILITY_UNRESOLVED",
          `“${text}” has no OC or VO yet, so it is labeled OC (on camera) for safety.`,
          `${path}/${document.schemaVersion === "script-document/v2" ? "primaryVisualSequence" : "hostVisibilitySpans"}`,
          { passage: { startTokenId: first.id, endTokenId: last.id, text } });
      }
    }

    const annotations: ResolvedAnnotation[] = [];
    for (const [index, annotation] of (block.annotations ?? []).entries()) {
      const jsonPath = `${path}/annotations/${index}`;
      const range = reading.wordsReadable && !isStale(jsonPath) ? resolveRange(narration, annotation.range) : undefined;
      if (range !== undefined) annotations.push({ annotation, ...range });
      else {
        warn("PROMPTER_NOTE_SKIPPED",
          `The note “${annotation.value}” is left out because the words it was attached to have changed.`,
          jsonPath, { entityId: annotation.id });
      }
    }

    let beats = reading.wordsReadable && !isStale(`${path}/performanceBeats`)
      ? resolveExplicitBeats(narration, block.performanceBeats ?? []) : undefined;
    if (beats === undefined && (block.performanceBeats?.length ?? 0) > 0) {
      warn("PROMPTER_BEATS_REBUILT",
        "This row’s saved recording passages no longer match its words, so it is recorded sentence by sentence.",
        `${path}/performanceBeats`);
    }
    if (beats === undefined || beats.length === 0) beats = deriveSentenceBeats(document, narration);

    rows.push({
      block: narration,
      blockIndex,
      reading,
      states,
      annotations,
      beats,
      navigationCues: settings.includeSectionNavigation ? pendingSections : [],
      labelSections,
    });
    pendingSections = [];
    labelSections = [];
  }
  return { rows, warnings };
}

function unresolvedPassages(states: readonly PrompterCamera[]): ResolvedRange[] {
  const passages: ResolvedRange[] = [];
  for (const [index, state] of states.entries()) {
    if (state !== "unresolved") continue;
    const open = passages.at(-1);
    if (open?.end === index) open.end = index + 1;
    else passages.push({ start: index, end: index + 1 });
  }
  return passages;
}

function prompterSpokenItem(row: BlockPlan, includeAnnotations: boolean, simplifyCameraChanges = false): PrompterSpokenItem {
  const { text, words, directions } = includeAnnotations
    ? row.reading
    : { text: row.block.text, words: row.block.tokens, directions: [] };
  return {
    kind: "spoken",
    sections: row.labelSections,
    text,
    words: words.map(({ startOffset, endOffset }) => ({ start: startOffset, end: endOffset })),
    directions,
    cameras: row.states,
    ...(simplifyCameraChanges ? { omittedCameraCues: briefCameraCues(row.block, row.states) } : {}),
    beatStarts: row.beats.map(({ start }) => start),
    notes: row.annotations
      .filter(({ annotation }) => includeAnnotations && annotation.includeInPrompter)
      .map(({ annotation, start }) => ({ word: start, cue: annotationCue(annotation) })),
  };
}

/** The same saved words, camera choices, directions and validated notes as the full prompter.
 * Pickup scripts choose sentences from these rows, without creating a full-script sidecar. */
export function pickupPrompterRowsV2(document: ScriptDocumentV2) {
  const { diagnostics } = validateScriptDocumentV2(document);
  const { rows, warnings } = planScript(document, camerasV2(document), diagnostics, {
    includeSectionNavigation: false, includeBeatNumbers: false,
  });
  return {
    rows: rows.map((row) => "direction" in row
      ? { kind: "direction" as const, text: row.direction }
      : { kind: "spoken" as const, rowId: row.block.id, tokenIds: row.block.tokens.map(({ id }) => id),
        annotated: prompterSpokenItem(row, true), plain: prompterSpokenItem(row, false) }),
    warnings,
  };
}

/** Per spoken word. A row that can't be projected has no entry, and is treated as unresolved. */
function camerasV2(document: ScriptDocumentV2): Map<string, PrompterCamera[]> {
  let rows: ReturnType<typeof projectPrimarySequenceV2>["rows"];
  try {
    ({ rows } = projectPrimarySequenceV2(document));
  } catch {
    return new Map();
  }
  return new Map(rows.map((row) => [row.blockId, row.tokens.map(({ hostState }) =>
    hostState === "on_camera" || hostState === "voiceover" ? hostState : "unresolved")]));
}

function resolveExplicitBeats(
  block: PrompterNarration,
  beats: readonly PerformanceBeat[],
): ResolvedBeat[] | undefined {
  const resolved = beats.map((beat) => ({ id: beat.id, range: resolveRange(block, beat.range) }));
  return resolved.every((beat): beat is { id: string; range: ResolvedRange } => beat.range !== undefined)
    ? resolved.map(({ id, range }) => ({ id, ...range }))
    : undefined;
}

function deriveSentenceBeats(
  document: Pick<SourceDocumentIdentity, "id" | "liveHeadSequence">,
  block: PrompterNarration,
): ResolvedBeat[] {
  const beats: ResolvedBeat[] = [];
  let start = 0;
  for (const [index, token] of block.tokens.entries()) {
    const next = block.tokens[index + 1];
    const endsSentence = next === undefined || isSentenceEnd(block, index);
    if (!endsSentence) continue;

    const first = block.tokens[start]!;
    beats.push({
      id: uuidV5(
        [
          document.id,
          String(document.liveHeadSequence),
          block.id,
          first.id,
          token.id,
        ].join("\u0000"),
      ),
      start,
      end: index + 1,
    });
    start = index + 1;
  }
  return beats;
}

function isV2Document(input: unknown): input is ScriptDocumentV2 {
  return typeof input === "object" && input !== null &&
    "schemaVersion" in input && input.schemaVersion === "script-document/v2";
}

function resolveRange(
  block: PrompterNarration,
  range: TextAnchorRange,
): ResolvedRange | undefined {
  const tokenIndex = new Map(
    block.tokens.map((token, index) => [token.id, index]),
  );
  const startToken = tokenIndex.get(range.startTokenId);
  const endToken = tokenIndex.get(range.endTokenId);
  if (startToken === undefined || endToken === undefined) return undefined;
  return {
    start: startToken + (range.startAffinity === "after" ? 1 : 0),
    end: endToken + (range.endAffinity === "after" ? 1 : 0),
  };
}

/** v1 camera spans per word. A gap, a stale span or two that disagree leave the word unresolved. */
function camerasV1(
  document: ScriptDocumentV1,
  diagnostics: readonly ValidationDiagnostic[],
): Map<string, PrompterCamera[]> {
  return new Map(document.activeDraft.blocks.flatMap((block, blockIndex) => {
    if (block.type !== "narration") return [];
    const choices = block.tokens.map(() => new Set<PrompterCamera>());
    for (const [index, span] of block.hostVisibilitySpans.entries()) {
      const path = `/activeDraft/blocks/${blockIndex}/hostVisibilitySpans/${index}/`;
      const range = diagnostics.some(({ jsonPath }) => jsonPath.startsWith(path)) ? undefined : resolveRange(block, span.range);
      if (range === undefined) continue;
      choices.slice(range.start, range.end).forEach((choice) => choice.add(span.state));
    }
    return [[block.id, choices.map((choice) => choice.size === 1 ? [...choice][0]! : "unresolved")] as const];
  }));
}

function sidecarBeats(plan: BlockPlan, includeAnnotations: boolean): PrompterExportV1["beats"] {
  return plan.beats.map((beat, index) => {
    const nextBeat = plan.beats[index + 1];
    const expectedEnd =
      nextBeat === undefined
        ? plan.block.text.length
        : textStart(plan.block, nextBeat.start);
    const beatAnnotations = plan.annotations.filter(
      (annotation) => annotation.start < beat.end && annotation.end > beat.start,
    );
    return {
      id: beat.id,
      expectedText: plan.block.text
        .slice(textStart(plan.block, beat.start), expectedEnd)
        .trim(),
      hostVisibility: plan.states
        .slice(beat.start, beat.end)
        .every((state) => state === "voiceover")
        ? "voiceover"
        : "on_camera",
      navigationCues: index === 0 ? [...plan.navigationCues] : [],
      annotations: beatAnnotations.map(({ annotation }) => ({
        id: annotation.id,
        kind: annotation.kind,
        value: annotation.value,
        visibleInPrompter: includeAnnotations && annotation.includeInPrompter,
      })),
    };
  });
}

function annotationCue(annotation: NarrationAnnotation): string {
  if (annotation.kind === "performance_note") {
    return `[PERFORMANCE: ${escapeCueText(annotation.value)}]`;
  }
  const label =
    annotation.kind === "pronunciation_alias"
      ? "PRONUNCIATION"
      : "PHONEME";
  return `[${label}: ${escapeCueText(annotation.range.quotedText)} = ${escapeCueText(annotation.value)}]`;
}

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .toSorted(([left], [right]) => compareText(left, right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("canonical JSON does not allow non-finite numbers");
  }
  return value;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function uuidV5(name: string): string {
  const namespace = Buffer.from(DERIVED_BEAT_NAMESPACE.replaceAll("-", ""), "hex");
  const bytes = createHash("sha1")
    .update(namespace)
    .update(name, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
