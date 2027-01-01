// #2558: the show's Intro and Outro, each placed in one row. A record outside the rows,
// so ordinary rows, pictures and sounds are exactly what they were without one.
import { createHash } from "node:crypto";
import type { NarrationBlockV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { rowTransitionConflictsV2, rowTransitionDividerV2 } from "./authoring-v2-row-transitions.js";

type Item = NonNullable<ScriptDocumentV2["introOutro"]>[number];
export type IntroV2 = Extract<Item, { kind: "intro" }>;
export type OutroV2 = Extract<Item, { kind: "outro" }>;
type Placement = IntroV2["placement"];
type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];

export const INTRO_PLACEMENT_DEFAULT_V2: Placement = { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 };

export type IntroOutroCommandV2 = {
  kind: "edit_intro_outro";
  edit:
    | { action: "add_intro"; rowId: string; version: IntroV2["version"] }
    | { action: "add_outro"; rowId: string; version: OutroV2["version"]; startTokenId: string }
    | { action: "set_picture"; picture: NonNullable<IntroV2["picture"]> }
    | { action: "place_picture"; placement: Partial<Placement> }
    | { action: "move_start"; startTokenId: string }
    | { action: "remove"; item: Item["kind"] };
};

/** Two people adding one at the same moment make the same record, and the same Swish, not a second one. */
function itemId(document: ScriptDocumentV2, name: string): string {
  const hex = createHash("sha256").update(`intro-outro:${document.id}:${name}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const spokenRow = (block: Block): block is NarrationBlockV2 =>
  block.type === "narration" && block.state === "active" && block.plainDirection !== true;
const wordsOf = (row: NarrationBlockV2) => row.tokens.filter((token) => token.spoken !== false);

/** The saved Intro or Outro, if its row is still in the script. */
export function introOutroItemV2<K extends Item["kind"]>(document: ScriptDocumentV2, kind: K): Extract<Item, { kind: K }> | undefined {
  const item = document.introOutro?.find((entry): entry is Extract<Item, { kind: K }> => entry.kind === kind);
  return item && document.activeDraft.blocks.some((row) => row.id === item.rowId) ? item : undefined;
}

/** A row with no picture of its own. An untouched row's On Camera default is not a choice. */
export function introOutroRowV2(row: Block | undefined): row is NarrationBlockV2 {
  if (!row || !spokenRow(row) || row.overlayEvents.length || row.attachedFootage || row.unattachedVisuals?.length) return false;
  const slots = row.primaryVisualSequence?.slots ?? [];
  const slot = slots[0];
  return slots.length === 0 || slots.length === 1 && slot?.kind === "content" && slot.relation.kind === "base" &&
    slot.payload.kind === "on_camera" && slot.payload.presenterChoiceId === null;
}

/** Every spoken word before the Outro's row, in order. */
function wordsBefore(document: ScriptDocumentV2, outroRowId: string) {
  const { blocks } = document.activeDraft;
  return blocks.slice(0, Math.max(0, blocks.findIndex((row) => row.id === outroRowId))).flatMap((row) =>
    spokenRow(row) ? wordsOf(row).map((token) => ({ blockId: row.id, tokenId: token.id, word: token.value })) : []);
}

/** Where the Outro's music starts now. `moved` says the chosen word is gone and this one followed it. */
export function outroMusicStartV2(document: ScriptDocumentV2, outro: OutroV2): { blockId: string; tokenId: string; word: string; moved: boolean } | null {
  const words = wordsBefore(document, outro.rowId);
  const start = outro.musicStart;
  const chosen = words.find((word) => word.tokenId === start.tokenId);
  if (chosen) return { ...chosen, moved: false };
  const byId = new Map(words.map((word) => [word.tokenId, word]));
  const following = start.followingTokenIds.find((id) => byId.has(id));
  const next = (following === undefined ? words.filter((word) => word.blockId === start.blockId)[start.wordsBefore] : byId.get(following)) ??
    words.find((word) => word.blockId === start.nextBlockId) ?? words.at(-1);
  return next ? { ...next, moved: true } : null;
}

function musicStart(document: ScriptDocumentV2, outroRowId: string, tokenId: string): OutroV2["musicStart"] | null {
  const words = wordsBefore(document, outroRowId);
  const index = words.findIndex((word) => word.tokenId === tokenId);
  const at = words[index];
  if (!at) return null;
  const inRow = words.filter((word) => word.blockId === at.blockId);
  return { blockId: at.blockId, tokenId, quotedWord: at.word, wordsBefore: inRow.indexOf(at),
    followingTokenIds: words.slice(index + 1, index + 21).map((word) => word.tokenId),
    nextBlockId: words.slice(index).find((word) => word.blockId !== at.blockId)?.blockId ?? null };
}

const inRange = (value: unknown, low: number, high: number, whole = true) => typeof value === "number" &&
  Number.isFinite(value) && value >= low && value <= high && (!whole || Number.isInteger(value));

/** Edit a copy. The caller checks the revision first and validates the whole script after. */
export function editIntroOutroV2(document: ScriptDocumentV2, command: IntroOutroCommandV2):
  { ok: true; document: ScriptDocumentV2 } | { ok: false; code: string; message: string } {
  const refuse = (code: string, message: string) => ({ ok: false as const, code, message });
  const working = structuredClone(document);
  const { edit } = command;
  const intro = introOutroItemV2(working, "intro"), outro = introOutroItemV2(working, "outro");
  const put = (item: Item) => {
    working.introOutro = [...(working.introOutro ?? []).filter((entry) => entry.kind !== item.kind), item];
  };
  if (edit.action === "add_intro" || edit.action === "add_outro") {
    const kind = edit.action === "add_intro" ? "intro" : "outro";
    if (kind === "intro" ? intro : outro) return refuse("INTRO_OUTRO_ALREADY_ADDED", "Already in this script");
    const row = working.activeDraft.blocks.find((block) => block.id === edit.rowId);
    if (!introOutroRowV2(row) || (intro ?? outro)?.rowId === edit.rowId || edit.action === "add_intro" && wordsOf(row).length > 0) {
      return refuse("INTRO_OUTRO_ROW_INVALID", "Choose an empty row.");
    }
    const common = { id: itemId(document, kind), rowId: row.id, version: { ...edit.version } };
    if (edit.action === "add_outro") {
      const start = musicStart(working, row.id, edit.startTokenId);
      if (!start) return refuse("OUTRO_START_INVALID", "Choose a word before the Outro’s row.");
      put({ ...common, kind: "outro", musicStart: start });
    } else {
      put({ ...common, kind: "intro", placement: { ...INTRO_PLACEMENT_DEFAULT_V2 } });
      // The Swish out of the Intro is an ordinary transition from here on.
      const rows = working.activeDraft.blocks.filter((block) => block.type !== "section");
      const next = rows[rows.findIndex((block) => block.id === row.id) + 1];
      const wall = next?.type === "visual_only" && next.payload.pictureKind === "wall_of_text";
      if (next && !wall && rowTransitionDividerV2(working.activeDraft.blocks, row.id, next.id) &&
          !rowTransitionConflictsV2(working.rowTransitions ?? [], row.id, next.id)) {
        (working.rowTransitions ??= []).push({ id: itemId(document, `swish:${row.id}:${next.id}`), fromRowId: row.id, toRowId: next.id, effect: "Swish",
          settings: { durationFrames: 16, alignment: "center" }, state: "active" });
      }
    }
  } else if (edit.action === "remove") {
    const item = edit.item === "intro" ? intro : outro;
    if (!item) return refuse("INTRO_OUTRO_NOT_FOUND", "It is no longer in this script.");
    const kept = working.introOutro!.filter((entry) => entry.kind !== item.kind);
    if (kept.length) working.introOutro = kept;
    else delete working.introOutro;
    if (item.kind === "intro" && working.rowTransitions) {
      working.rowTransitions = working.rowTransitions.filter((pair) => !(pair.fromRowId === item.rowId && pair.effect === "Swish"));
      if (!working.rowTransitions.length) delete working.rowTransitions;
    }
  } else if (edit.action === "move_start") {
    if (!outro) return refuse("INTRO_OUTRO_NOT_FOUND", "It is no longer in this script.");
    const start = musicStart(working, outro.rowId, edit.startTokenId);
    if (!start) return refuse("OUTRO_START_INVALID", "Choose a word before the Outro’s row.");
    put({ ...outro, musicStart: start });
  } else {
    if (!intro) return refuse("INTRO_OUTRO_NOT_FOUND", "It is no longer in this script.");
    put(edit.action === "set_picture" ? { ...intro, picture: structuredClone(edit.picture) } : { ...intro, placement: { ...intro.placement, ...edit.placement } });
  }
  return { ok: true, document: working };
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const version = (value: unknown) => record(value) && exact(value, ["id", "name"]) && typeof value.id === "string" &&
  typeof value.name === "string" && value.name.length > 0;

/** Exact JSON shapes only. The schema checks a picture's fields when the script is validated. */
export function validIntroOutroCommandV2(value: unknown): value is IntroOutroCommandV2 {
  if (!record(value) || value.kind !== "edit_intro_outro" || !exact(value, ["kind", "edit"]) || !record(value.edit)) return false;
  const { edit } = value;
  switch (edit.action) {
    case "add_intro": return exact(edit, ["action", "rowId", "version"]) && uuid(edit.rowId) && version(edit.version);
    case "add_outro": return exact(edit, ["action", "rowId", "version", "startTokenId"]) && uuid(edit.rowId) && uuid(edit.startTokenId) && version(edit.version);
    case "set_picture": return exact(edit, ["action", "picture"]) && record(edit.picture);
    case "place_picture": {
      // Only the settings that changed, so someone else's change to another one stays.
      const at = edit.placement;
      return exact(edit, ["action", "placement"]) && record(at) && Object.keys(at).length > 0 && Object.entries(at).every(([key, value]) =>
        key === "size" ? inRange(value, 50, 300) : key === "photoBoost" ? inRange(value, 0, 100) :
        key === "rotation" ? inRange(value, -45, 45) : (key === "x" || key === "y") && inRange(value, -45, 45, false));
    }
    case "move_start": return exact(edit, ["action", "startTokenId"]) && uuid(edit.startTokenId);
    case "remove": return exact(edit, ["action", "item"]) && (edit.item === "intro" || edit.item === "outro");
    default: return false;
  }
}
