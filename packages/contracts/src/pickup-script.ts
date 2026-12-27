/** TL#2011: turn the saved Recording list into a temporary, readable pickup script. */
import type { ScriptDocumentV2 } from "./generated/contracts-v2.js";
import type { PresenterPickupMarkV2, PresenterRecordingEntryV2, PresenterRecordingStatusV2 } from "./presenter-recording-status.js";
import { pickupPrompterRowsV2, type PrompterWarning } from "./prompter-export.js";
import { escapeCueText, prompterCuePosition, renderPrompterText, sectionCue, type PrompterCamera, type PrompterSpokenItem } from "./prompter-text.js";

export interface PickupLine {
  /** The first saved spoken token of the sentence. */
  id: string;
  rowId: string;
  endTokenId: string;
  /** Saved spoken text, including its punctuation, but not directions or camera labels. */
  text: string;
  /** Actual saved cuts for the grey BEFORE/AFTER lines (offsets into text). */
  cameraCues: readonly { offset: number; camera: PrompterCamera }[];
  /** A sentence that is even partly on camera is read entirely on camera. */
  readCamera: PrompterCamera;
}

export interface PickupPassageChoice {
  excluded?: boolean;
  /** Number of adjacent sentences added to read on either side. Zero undoes the addition. */
  before?: number;
  after?: number;
}

export interface PickupScriptOptions {
  /** Local to this pickup script, keyed by passage id. No persisted edits. */
  choices?: Readonly<Record<string, PickupPassageChoice>>;
  includeContext?: boolean;
  includeNonSpokenAnnotations?: boolean;
  /** Label the first passage read from each section. Off when left out, as in the full script. */
  includeSectionNavigation?: boolean;
}

export interface PickupPassage {
  id: string;
  included: boolean;
  /** The original Recording entries covered by this passage, including overlapping reasons. */
  reasons: readonly Pick<PresenterRecordingEntryV2, "kind" | "rowId" | "startTokenId" | "endTokenId">[];
  lines: readonly PickupLine[];
  addedLineIds: readonly string[];
  before: PickupLine | null;
  after: PickupLine | null;
  /** The label written above this passage: its section's name, where one is asked for and starts here. */
  section: string | null;
  /** Text to read, with in-line camera markers and optional directions and notes. */
  readText: string;
}

export interface PickupScript {
  passages: readonly PickupPassage[];
  warnings: readonly PrompterWarning[];
  canCreate: boolean;
  text: string;
}

interface Line {
  view: PickupLine;
  annotated: PrompterSpokenItem;
  plain: PrompterSpokenItem;
  leadingDirections: string[];
  trailingDirections: string[];
  marks: readonly PresenterPickupMarkV2[];
}

interface Range {
  from: number;
  /** Exclusive. */
  to: number;
}

interface Group extends Range {
  reasons: PickupPassage["reasons"][number][];
}

/**
 * Both inputs must be the same saved script snapshot (the caller's saved-document
 * read and its #1928 result). Never derive recording states from the document,
 * the copied text, or a past export. This function has no persistence or I/O.
 */
export function buildPickupScriptV2(
  document: ScriptDocumentV2, status: Pick<PresenterRecordingStatusV2, "entries" | "sentences">,
  options: PickupScriptOptions = {},
): PickupScript {
  const source = pickupPrompterRowsV2(document);
  const lines: Line[] = [];
  const byToken = new Map<string, number>();
  const sentencesByRow = new Map<string, typeof status.sentences>();
  for (const sentence of status.sentences) {
    const row = sentencesByRow.get(sentence.rowId);
    if (row) row.push(sentence);
    else sentencesByRow.set(sentence.rowId, [sentence]);
  }
  let pending: string[] = [];
  for (const row of source.rows) {
    if (row.kind === "direction") { pending.push(row.text); continue; }
    const positions = new Map(row.tokenIds.map((id, index) => [id, index]));
    for (const sentence of sentencesByRow.get(row.rowId) ?? []) {
      const from = positions.get(sentence.startTokenId);
      const last = positions.get(sentence.endTokenId);
      // A stale/absent anchor isn't permission to read some different words.
      if (from === undefined || last === undefined || last < from) continue;
      const to = last + 1;
      const plain = sliceItem(row.plain, from, to);
      const annotated = sliceItem(row.annotated, from, to);
      const readCamera = sentenceCamera(plain.cameras);
      const cameraCues = plain.cameras.flatMap((camera, index) => index === 0 || camera !== plain.cameras[index - 1]
        ? [{ offset: prompterCuePosition(plain, index), camera }] : []);
      for (const id of row.tokenIds.slice(from, to)) byToken.set(id, lines.length);
      lines.push({
        view: { id: sentence.startTokenId, rowId: row.rowId, endTokenId: sentence.endTokenId, text: plain.text, cameraCues, readCamera },
        annotated, plain, leadingDirections: pending, trailingDirections: [], marks: sentence.pickups,
      });
      pending = [];
    }
    // A direction belongs to the next narration row, not an unrelated later row.
    pending = [];
  }
  if (pending.length > 0 && lines.length > 0) lines.at(-1)!.trailingDirections = pending;

  // Some Recording entries name only the words that lost their picture. Expand
  // them to their sentence(s); entries that now intersect share a single read.
  const ranges: Group[] = [];
  const cameraRequired = new Set<number>();
  for (const { kind, rowId, startTokenId, endTokenId } of status.entries) {
    const from = byToken.get(startTokenId);
    const last = byToken.get(endTokenId);
    if (from === undefined || last === undefined || last < from || lines[from]!.view.rowId !== rowId || lines[last]!.view.rowId !== rowId) continue;
    const to = last + 1;
    ranges.push({ from, to, reasons: [{ kind, rowId, startTokenId, endTokenId }] });
    if (kind === "video_missing") for (let index = from; index < to; index++) cameraRequired.add(index);
  }
  const groups: Group[] = [];
  for (const range of ranges.sort((left, right) => left.from - right.from)) {
    const previous = groups.at(-1);
    if (previous && range.from < previous.to) {
      previous.to = Math.max(previous.to, range.to);
      previous.reasons.push(...range.reasons);
    } else groups.push(range);
  }

  // Reserve all chosen original lines first. Adding context never steals a line
  // from another chosen passage; two competing additions are resolved in script order.
  const chosen = groups.map((group) => {
    const id = lines[group.from]!.view.id;
    const choice = options.choices?.[id];
    return { group, id, included: choice?.excluded !== true, choice, from: group.from, to: group.to };
  });
  const occupied = new Set<number>();
  for (const range of chosen) if (range.included) for (let i = range.from; i < range.to; i++) occupied.add(i);
  for (const range of chosen) {
    if (!range.included) continue;
    const count = (value: number | undefined) => value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : 0;
    for (let i = 0; i < count(range.choice?.before) && range.from > 0 && !occupied.has(range.from - 1); i++) occupied.add(--range.from);
    for (let i = 0; i < count(range.choice?.after) && range.to < lines.length && !occupied.has(range.to); i++) occupied.add(range.to++);
  }

  const sectionOf = new Map<string, { id: string; title: string }>();
  let section: { id: string; title: string } | undefined;
  for (const block of document.activeDraft.blocks) {
    if (block.type === "section") section = block;
    else if (section) sectionOf.set(block.id, section);
  }
  let labeled: string | undefined;
  const sectionLabel = (rowId: string): string | null => {
    const at = sectionOf.get(rowId);
    if (!options.includeSectionNavigation || !at || at.id === labeled) return null;
    labeled = at.id;
    return sectionCue(at.title);
  };
  const contextShown = new Set<number>();
  const notesShown = new Set<string>();
  const shownRows = new Set<string>();
  const annotations = options.includeNonSpokenAnnotations !== false;
  const context = (index: number): PickupLine | null => {
    if (!lines[index] || occupied.has(index) || contextShown.has(index)) return null;
    contextShown.add(index);
    shownRows.add(lines[index].view.rowId);
    return lines[index].view;
  };
  const passages: PickupPassage[] = chosen.map(({ group, id, included, from, to }) => {
    const read = lines.slice(from, to);
    const views = read.map((line, index) => cameraRequired.has(from + index) && line.view.readCamera !== "unresolved"
      ? { ...line.view, readCamera: "on_camera" as const } : line.view);
    if (included) views.forEach(({ rowId }) => shownRows.add(rowId));
    return {
      id, included, reasons: group.reasons, lines: views,
      addedLineIds: views.filter((_, index) => from + index < group.from || from + index >= group.to).map(({ id: lineId }) => lineId),
      // The passage's own section, even when a line added before it is from the one above.
      section: included ? sectionLabel(lines[group.from]!.view.rowId) : null,
      before: included ? context(from - 1) : null,
      after: included ? context(to) : null,
      readText: renderRead(read, views, annotations, included ? notesShown : new Set()),
    };
  });
  const copied = passages.filter(({ included }) => included).map(({ section: label, before, after, readText }) => [
    label,
    options.includeContext !== false && before ? `[B: ${escapeCueText(before.text)}]` : null,
    readText,
    options.includeContext !== false && after ? `[A: ${escapeCueText(after.text)}]` : null,
  ].filter((line): line is string => line !== null).join("\n"));
  return {
    passages, canCreate: copied.length > 0, text: copied.length ? `${copied.join("\n\n")}\n` : "",
    warnings: source.warnings.filter(({ blockId }) => shownRows.has(blockId)),
  };
}

function sentenceCamera(cameras: readonly PrompterCamera[]): PrompterCamera {
  if (cameras.includes("unresolved") || cameras.length === 0) return "unresolved";
  return cameras.includes("on_camera") ? "on_camera" : "voiceover";
}

/** Keep punctuation and the directions just in front of the first word, using
 * the same cut position as the full prompter's camera/annotation renderer. */
function sliceItem(item: PrompterSpokenItem, from: number, to: number): PrompterSpokenItem {
  const start = prompterCuePosition(item, from);
  const end = to === item.words.length ? item.text.length : prompterCuePosition(item, to);
  const chunk = item.text.slice(start, end);
  const offset = start + chunk.length - chunk.trimStart().length;
  const shift = ({ start, end }: { start: number; end: number }) => ({ start: start - offset, end: end - offset });
  return {
    kind: "spoken", sections: [], text: chunk.trim(), words: item.words.slice(from, to).map(shift),
    directions: item.directions.filter((direction) => direction.start >= start && direction.end <= end).map(shift),
    cameras: item.cameras.slice(from, to), beatStarts: [],
    notes: item.notes.filter(({ word }) => word >= from && word < to).map(({ word, cue }) => ({ word: word - from, cue })),
  };
}

/** Each passage is rendered independently, forcing its first camera cue. A
 * context sentence added to it is now part of the same continuous read. */
function renderRead(lines: readonly Line[], views: readonly PickupLine[], annotations: boolean, notesShown: Set<string>): string {
  let text = "";
  const words: { start: number; end: number }[] = [];
  const directions: typeof words = [];
  const cameras: PrompterCamera[] = [];
  const notes: { word: number; cue: string }[] = [];
  const addDirection = (direction: string) => {
    const start = text.length;
    text += direction;
    directions.push({ start, end: text.length });
    text += " ";
  };
  for (const [index, line] of lines.entries()) {
    if (text.length > 0 && !/\s$/u.test(text)) text += " ";
    if (annotations) {
      line.leadingDirections.forEach(addDirection);
      for (const mark of line.marks) {
        if (!mark.note.trim() || notesShown.has(mark.id)) continue;
        notesShown.add(mark.id);
        notes.push({ word: words.length, cue: `[NOTE: ${escapeCueText(mark.note)}]` });
      }
    }
    const item = annotations ? line.annotated : line.plain;
    const offset = text.length;
    const shift = ({ start, end }: { start: number; end: number }) => ({ start: start + offset, end: end + offset });
    item.notes.forEach(({ word, cue }) => notes.push({ word: words.length + word, cue }));
    text += item.text;
    words.push(...item.words.map(shift));
    directions.push(...item.directions.map(shift));
    cameras.push(...item.words.map(() => views[index]!.readCamera));
    if (annotations && line.trailingDirections.length > 0) {
      text += " ";
      line.trailingDirections.forEach(addDirection);
    }
  }
  return renderPrompterText([{ kind: "spoken", text, words, directions, cameras, notes, sections: [], beatStarts: [] }], false).trimEnd();
}
