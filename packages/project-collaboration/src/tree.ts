import * as Y from "yjs";

/**
 * Mapping between the saved script JSON and the shared Yjs document.
 *
 * - Anything with an ID (a row, a supporting item, an Idea) is one entry in a
 *   Yjs map keyed by that ID. Moving it changes one position value; it can
 *   never be duplicated or dropped by a merge of two moves.
 * - Fields of such an entity merge one by one (last writer wins per field).
 * - A row's take choices are entries of the row itself, not of a list value:
 *   the list exists only while it has items, and two people adding its first
 *   item, or one clearing what the other adds to, must both be kept.
 * - Prose (`text`, a section `title`) is shared text and merges per character.
 * - Narration word tokens are never stored: they are computed from the shared
 *   text, so they always agree with it. A word keeps its ID for as long as its
 *   first character survives.
 *
 * Materializing is a pure function of the Yjs state, so every client and the
 * server compute exactly the same JSON from the same state.
 *
 * This module has no Node dependency; the browser editor (#73) can use it.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export type Shape =
  | { readonly kind: "map"; readonly fields: ShapeFields }
  | { readonly kind: "list"; readonly element: ShapeFields; readonly retainRemoved?: boolean }
  | { readonly kind: "entries"; readonly element?: ShapeFields; readonly anyType?: boolean }
  | { readonly kind: "text" }
  | { readonly kind: "tokens" };
export type ShapeFields = Readonly<Record<string, Shape>>;

const ENTITY: ShapeFields = {};
const ENTRIES: Shape = { kind: "entries" };
const ROW: ShapeFields = {
  text: { kind: "text" },
  title: { kind: "text" },
  tokens: { kind: "tokens" },
  overlayEvents: { kind: "list", element: ENTITY },
  presenterReadings: ENTRIES,
  presenterPickups: ENTRIES,
  presenterCuts: ENTRIES,
  presenterShortlist: ENTRIES,
  presenterRemoved: ENTRIES,
};
const list = (element: ShapeFields): Shape => ({ kind: "list", element });
// Kept beside the script's own fields, so two people adding the first Intro and the first Outro
// at once keep both. Each picture setting merges by itself (#2558).
const INTRO_OUTRO: Shape = { kind: "entries", anyType: true, element: { placement: { kind: "map", fields: {} } } };

const DOCUMENT: ShapeFields = {
  activeDraft: { kind: "map", fields: { blocks: list(ROW), supportingItems: list(ENTITY) } },
  // Extras currently live in the Stash fields of the script document.
  stash: { kind: "list", element: ENTITY, retainRemoved: true },
  stashSections: list(ENTITY),
  stashGroups: list(ENTITY),
  // stashResearchItems is ordinary JSON: keep its frozen payload and section/note
  // coordinates together rather than merging independently editable snapshot fields.
  rowTransitions: list(ENTITY),
  introOutro: INTRO_OUTRO,
  rowAudioSpans: list(ENTITY),
  rowReferences: list(ENTITY),
};

/** One project = one shared document holding the script (Draft and Extras) and Ideas. */
export const ROOT_SHAPE: ShapeFields = {
  document: { kind: "map", fields: DOCUMENT },
  ideas: { kind: "map", fields: { items: list({ text: { kind: "text" } }) } },
};

export const ROOT_KEY = "vera";
const POSITION = "\u0000pos";
const TOKEN_SEEDS = "\u0000seed";
const TOKEN_PIN = "\u0000pin";
const STASH_BUNDLE = "\u0000stashBundle";
const STASH_PRESENT = "\u0000stashPresent";
const ENTRY = "\u0000entry:";
const entryPrefix = (field: string): string => `${ENTRY}${field}:`;
const hidden = (key: string): boolean => key.startsWith("\u0000");
const shareField = (key: string, fields: ShapeFields): boolean =>
  !hidden(key) || (key === STASH_BUNDLE && fields === ROW) ||
  (key === STASH_PRESENT && fields === DOCUMENT);

type YMap = Y.Map<unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone<T extends Json>(value: T): T {
  return structuredClone(value);
}

/** Deep equality that ignores object key order. */
export function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((item, index) => sameJson(item, right[index]));
  }
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

/** An array can be a keyed list only when every element is an object with its own unique ID. */
function keyable(value: unknown): value is JsonObject[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!isObject(item) || typeof item.id !== "string" || !item.id || seen.has(item.id)) return false;
    seen.add(item.id);
  }
  return true;
}

/**
 * The Draft block map also owns the entities for rows in Extras. Each row
 * carries its location, and the ordered bundle list supplies bundle metadata.
 * Moving a row between surfaces never replaces its Y.Map or Y.Text.
 */
function storeRows(root: JsonObject): JsonObject {
  const { document } = root;
  if (!isObject(document)) return root;
  const { activeDraft, stash } = document;
  if (!isObject(activeDraft) || !keyable(activeDraft.blocks) || (stash !== undefined && !keyable(stash))) return root;
  const blocks = activeDraft.blocks.map((row) => {
    if (!Object.hasOwn(row, STASH_BUNDLE)) return row;
    const copy = { ...row };
    delete copy[STASH_BUNDLE];
    return copy;
  });
  const bundles: JsonObject[] = [];
  for (const bundle of stash ?? []) {
    if (!keyable(bundle.rows)) return root;
    blocks.push(...bundle.rows.map((row) => ({ ...row, [STASH_BUNDLE]: bundle.id! })));
    bundles.push({ ...bundle, rows: [] });
  }
  if (!keyable(blocks)) return root;
  return {
    ...root,
    document: {
      ...document,
      activeDraft: { ...activeDraft, blocks },
      stash: bundles,
      [STASH_PRESENT]: stash !== undefined,
    },
  };
}

function projectRows(root: JsonObject): JsonObject {
  const { document } = root;
  if (!isObject(document) || typeof document[STASH_PRESENT] !== "boolean") return root;
  const present = document[STASH_PRESENT];
  delete document[STASH_PRESENT];
  const { activeDraft, stash } = document;
  if (!isObject(activeDraft) || !keyable(activeDraft.blocks) || !keyable(stash)) return root;
  const rowsByBundle = new Map<string, JsonObject[]>();
  activeDraft.blocks = activeDraft.blocks.filter((row) => {
    const bundle = row[STASH_BUNDLE];
    delete row[STASH_BUNDLE];
    if (typeof bundle !== "string") return true;
    const rows = rowsByBundle.get(bundle) ?? [];
    rows.push(row);
    rowsByBundle.set(bundle, rows);
    return false;
  });
  const bundles = stash.flatMap((bundle) => {
    const rows = rowsByBundle.get(bundle.id as string);
    return rows?.length ? [{ ...bundle, rows }] : [];
  });
  if (present || bundles.length) document.stash = bundles;
  else delete document.stash;
  return root;
}

/** An old saved tree remains readable until the server upgrades it in place. */
export function needsRowUpgrade(doc: Y.Doc): boolean {
  const document = doc.getMap(ROOT_KEY).get("document");
  return document instanceof Y.Map && !document.has(STASH_PRESENT);
}

/** Call under the project's storage lock and broadcast the resulting Yjs update. */
export function upgradeRows(doc: Y.Doc): boolean {
  if (!needsRowUpgrade(doc)) return false;
  const rootMap = doc.getMap(ROOT_KEY);
  const before = readFields(rootMap, ROOT_SHAPE);
  const after = storeRows(before);
  if (before === after) return false;
  applyFields(rootMap, before, after, ROOT_SHAPE);
  return true;
}

// ---- positions -------------------------------------------------------------

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const digit = (value: string | undefined): number => value === undefined ? 0 : Math.max(0, DIGITS.indexOf(value));

/** A key strictly between `low` and `high` (null = no upper bound). Keys never end in "0". */
export function positionBetween(low: string, high: string | null): string {
  let out = "";
  let upper = high;
  for (let index = 0; ; index += 1) {
    const a = digit(low[index]);
    const b = upper !== null && index < upper.length ? digit(upper[index]) : DIGITS.length;
    if (b - a > 1) return out + DIGITS[a + ((b - a) >> 1)]!;
    out += DIGITS[a]!;
    if (b - a === 1) upper = null;
  }
}

/** Evenly spread starting keys, so later inserts between neighbours stay short. */
function initialPositions(count: number): string[] {
  let width = 1;
  while (DIGITS.length ** width <= count + 1) width += 1;
  const step = Math.floor(DIGITS.length ** width / (count + 1));
  return Array.from({ length: count }, (_, index) => {
    let value = (index + 1) * step;
    let key = "";
    for (let place = 0; place < width; place += 1) {
      key = DIGITS[value % DIGITS.length]! + key;
      value = Math.floor(value / DIGITS.length);
    }
    return key.replace(/0+$/u, "");
  });
}

function positionOf(element: unknown): string | undefined {
  const value = element instanceof Y.Map ? (element as YMap).get(POSITION) : undefined;
  return typeof value === "string" ? value : undefined;
}

/** A list's elements in order. `prefix` picks one entry field out of a row's own keys. */
function orderedEntries(listMap: YMap, prefix = ""): [string, YMap][] {
  const entries: [string, YMap, string][] = [];
  listMap.forEach((value, key) => {
    if (value instanceof Y.Map && key.startsWith(prefix)) entries.push([key.slice(prefix.length), value as YMap, positionOf(value) ?? ""]);
  });
  entries.sort((a, b) => a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return entries.map(([key, value]) => [key, value]);
}

// ---- narration tokens ------------------------------------------------------

/** Deterministic 128-bit mix, formatted as a UUID. Identity only; not a security boundary. */
function derivedUuid(name: string): string {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1]
    .map((part) => (part >>> 0).toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const derivedTokenId = (key: string | null, index: number): string => derivedUuid(`vera-token:${key ?? index}`);

/** The Yjs identity of the character at `index`: stable for as long as that character exists. */
export function characterKey(text: Y.Text, index: number): string | null {
  const item = Y.createRelativePositionFromTypeIndex(text, index).item;
  return item ? `${item.client}:${item.clock}` : null;
}

interface Token { id: string; value: string; startOffset: number; endOffset: number; spoken?: false }

/** Seed-map keys starting with this are restored-range aliases, not token IDs (see `carryRestoredTokenIds`). */
const ALIAS = "~";
interface AliasRange { start: number; length: number; client: number; clock: number }
type AliasIndex = Map<number, AliasRange[]>;

/** The restored-range aliases recorded in a row's seed map, by the client of the restored characters. */
function aliasIndex(seeds: unknown): AliasIndex {
  const index: AliasIndex = new Map();
  if (!(seeds instanceof Y.Map)) return index;
  for (const [name, value] of (seeds as YMap).entries()) {
    if (!name.startsWith(ALIAS) || typeof value !== "string") continue;
    const [client, start] = name.slice(1).split(":").map(Number);
    const [from, clock, length] = value.split(":").map(Number);
    if (![client, start, from, clock, length].every((part) => Number.isInteger(part))) continue;
    const ranges = index.get(client!) ?? [];
    ranges.push({ start: start!, length: length!, client: from!, clock: clock! });
    index.set(client!, ranges);
  }
  for (const ranges of index.values()) ranges.sort((left, right) => left.start - right.start);
  return index;
}

/** The character a restored character stands for, following restores of restores. */
function originalKey(index: AliasIndex, key: string): string {
  let [client, clock] = key.split(":").map(Number) as [number, number];
  for (let hops = 0; index.size && hops < 64; hops += 1) {
    const ranges = index.get(client);
    let low = 0;
    let high = (ranges?.length ?? 0) - 1;
    let found: AliasRange | undefined;
    while (ranges && low <= high) {
      const middle = (low + high) >> 1;
      const range = ranges[middle]!;
      if (clock < range.start) high = middle - 1;
      else if (clock >= range.start + range.length) low = middle + 1;
      else { found = range; break; }
    }
    if (!found) break;
    clock = found.clock + (clock - found.start);
    client = found.client;
  }
  return `${client}:${clock}`;
}

/**
 * Words are runs of characters that are neither whitespace nor square
 * brackets. Words inside one tight `[...]` pair are a nonspoken direction. In
 * a whole-row plain direction every bracket is literal and nothing is spoken.
 * A word starting on a restored character keeps the ID of the character it
 * restores; if two copies of one word exist (two people restored it), the
 * later copy in the text gets its own ID, so IDs stay unique in the row.
 */
function deriveTokens(row: YMap, text: Y.Text): Token[] {
  const content = text.toJSON();
  const plain = row.get("plainDirection") === true;
  const seeds = row.get(TOKEN_SEEDS);
  const aliases = aliasIndex(seeds);
  const used = new Set<string>();
  const tokens: Token[] = [];
  for (const match of content.matchAll(plain ? /\S+/gu : /[^\s[\]]+/gu)) {
    const key = characterKey(text, match.index);
    const lookup = (name: string | null) => {
      const seeded = name !== null && seeds instanceof Y.Map ? (seeds as YMap).get(name) : undefined;
      return typeof seeded === "string" ? seeded : undefined;
    };
    let id = lookup(key);
    if (id === undefined) {
      const root = key === null ? null : originalKey(aliases, key);
      id = lookup(root) ?? derivedTokenId(root, match.index);
    }
    for (let copy = 1; used.has(id); copy += 1) id = derivedUuid(`vera-token:${key ?? match.index}:copy${copy}`);
    used.add(id);
    tokens.push({
      id,
      value: match[0],
      startOffset: match.index,
      endOffset: match.index + match[0].length,
      ...(plain ? { spoken: false as const } : {}),
    });
  }
  if (plain) return tokens;
  let index = 0;
  while (index < tokens.length) {
    const first = tokens[index]!;
    if (content[first.startOffset - 1] !== "[" || content[first.startOffset - 2] === "[") { index += 1; continue; }
    let last = index;
    while (last + 1 < tokens.length &&
        !/[[\]]/u.test(content.slice(tokens[last]!.endOffset, tokens[last + 1]!.startOffset))) last += 1;
    const close = tokens[last]!.endOffset;
    if (content[close] === "]" && content[close + 1] !== "]") {
      for (let inside = index; inside <= last; inside += 1) tokens[inside]!.spoken = false;
    }
    index = last + 1;
  }
  return tokens;
}

function consistentTokens(text: string, tokens: unknown): tokens is Token[] {
  if (!Array.isArray(tokens)) return false;
  let previousEnd = 0;
  for (const token of tokens as unknown[]) {
    if (!isObject(token) || typeof token.id !== "string" ||
        typeof token.startOffset !== "number" || typeof token.endOffset !== "number" ||
        token.startOffset < previousEnd || token.endOffset <= token.startOffset ||
        text.slice(token.startOffset, token.endOffset) !== token.value) return false;
    previousEnd = token.endOffset;
  }
  return true;
}

/**
 * Keep the IDs (and, when our word rule would disagree, the exact tokens) that
 * a saved script supplied. Tokens that do not match their text are ignored and
 * recomputed, so an edit that only changed `text` needs no token bookkeeping.
 */
function adoptTokens(row: YMap, after: JsonObject): void {
  const text = row.get("text");
  if (!(text instanceof Y.Text)) {
    if (after.tokens !== undefined) row.set("tokens", clone(after.tokens));
    return;
  }
  if (row.has("tokens")) row.delete("tokens");
  let seeds = row.get(TOKEN_SEEDS) as YMap | undefined;
  if (!(seeds instanceof Y.Map)) {
    seeds = new Y.Map();
    row.set(TOKEN_SEEDS, seeds);
  }
  const content = text.toJSON();
  const supplied = after.tokens;
  if (typeof after.text !== "string" || after.text !== content || !consistentTokens(content, supplied)) {
    if (row.has(TOKEN_PIN)) row.delete(TOKEN_PIN);
    return;
  }
  if (!sameJson(deriveTokens(row, text), supplied)) {
    for (const token of supplied) {
      const key = characterKey(text, token.startOffset);
      if (key !== null && seeds.get(key) !== token.id) seeds.set(key, token.id);
    }
  }
  if (sameJson(deriveTokens(row, text), supplied)) {
    if (row.has(TOKEN_PIN)) row.delete(TOKEN_PIN);
  } else {
    row.set(TOKEN_PIN, { text: content, tokens: clone(supplied as unknown as Json) });
  }
}

// ---- JSON -> Yjs -----------------------------------------------------------

function writeValue(parent: YMap, key: string, value: Json, shape: Shape | undefined): void {
  if (shape?.kind === "text" && typeof value === "string") {
    const text = new Y.Text();
    parent.set(key, text);
    if (value) text.insert(0, value);
  } else if (shape?.kind === "list" && keyable(value)) {
    const listMap: YMap = new Y.Map();
    parent.set(key, listMap);
    const positions = initialPositions(value.length);
    value.forEach((element, index) => { writeElement(listMap, element, positions[index]!, shape.element); });
  } else if (shape?.kind === "entries" && keyable(value)) {
    const positions = initialPositions(value.length);
    value.forEach((element, index) => { writeElement(parent, element, positions[index]!, shape.element ?? ENTITY, entryPrefix(key)); });
  } else if (shape?.kind === "map" && isObject(value)) {
    const map: YMap = new Y.Map();
    parent.set(key, map);
    writeFields(map, value, shape.fields);
  } else {
    parent.set(key, clone(value));
  }
}

function writeFields(map: YMap, value: JsonObject, fields: ShapeFields): void {
  for (const [key, item] of Object.entries(value)) {
    if (shareField(key, fields) && fields[key]?.kind !== "tokens") writeValue(map, key, item, fields[key]);
  }
  if (fields.tokens && Object.hasOwn(value, "tokens")) adoptTokens(map, value);
}

function writeElement(listMap: YMap, value: JsonObject, position: string, fields: ShapeFields, prefix = ""): void {
  const element: YMap = new Y.Map();
  listMap.set(prefix + (value.id as string), element);
  element.set(POSITION, position);
  writeFields(element, value, fields);
}

/** Fill an empty shared document from saved JSON. Call inside a transaction. */
export function seedRoot(doc: Y.Doc, value: JsonObject): void {
  writeFields(doc.getMap(ROOT_KEY), storeRows(value), ROOT_SHAPE);
}

// ---- Yjs -> JSON -----------------------------------------------------------

function readValue(value: unknown, shape: Shape | undefined): Json {
  if (value instanceof Y.Text) return value.toJSON();
  if (value instanceof Y.Map) {
    const map = value as YMap;
    if (shape?.kind === "list") {
      return orderedEntries(map).map(([id, element]) => ({ ...readFields(element, shape.element), id }));
    }
    return readFields(map, shape?.kind === "map" ? shape.fields : {});
  }
  return clone(value as Json);
}

function readFields(map: YMap, fields: ShapeFields): JsonObject {
  const out: JsonObject = {};
  for (const key of [...map.keys()].sort()) {
    if (shareField(key, fields)) out[key] = readValue(map.get(key), fields[key]);
  }
  // Only a narration row can hold these. If a concurrent edit left the row
  // without words, they wait unseen and return with the narration.
  for (const [field, shape] of Object.entries(fields)) {
    if (shape.kind !== "entries" || Object.hasOwn(out, field) || !shape.anyType && map.get("type") !== "narration") continue;
    const items = orderedEntries(map, entryPrefix(field)).map(([id, element]) => ({ ...readFields(element, shape.element ?? ENTITY), id }));
    if (items.length) out[field] = items;
  }
  const text = map.get("text");
  if (fields.tokens && text instanceof Y.Text && map.get(TOKEN_SEEDS) instanceof Y.Map) {
    const pin = map.get(TOKEN_PIN);
    out.tokens = isObject(pin) && pin.text === out.text && pin.tokens !== undefined
      ? clone(pin.tokens)
      : deriveTokens(map, text) as unknown as Json;
  }
  return out;
}

/** The whole shared document as plain JSON: `{ document, ideas }`. */
export function readRoot(doc: Y.Doc): JsonObject {
  return projectRows(readFields(doc.getMap(ROOT_KEY), ROOT_SHAPE));
}

function savedRows(doc: Y.Doc): YMap | undefined {
  let node: unknown = doc.getMap(ROOT_KEY);
  for (const key of ["document", "activeDraft", "blocks"]) {
    node = node instanceof Y.Map ? (node as YMap).get(key) : undefined;
  }
  return node instanceof Y.Map ? node as YMap : undefined;
}

function findDraftRow(doc: Y.Doc, rowId: string): YMap | undefined {
  const node = savedRows(doc)?.get(rowId);
  if (!(node instanceof Y.Map) || node.has(STASH_BUNDLE)) return undefined;
  return node as YMap;
}

export function findDraftRowText(doc: Y.Doc, rowId: string, field: "text" | "title" = "text"): Y.Text | undefined {
  const text = findDraftRow(doc, rowId)?.get(field);
  return text instanceof Y.Text ? text : undefined;
}

const SPLIT_GENERATIONS = "vera-split-generations";
const APPEND_BASIS = "vera-append-basis";
interface SplitRange { client: number; clock: number; length: number }
interface SplitGeneration { row: string; text: string; basis: Uint8Array; ranges: SplitRange[] }

function splitGeneration(value: unknown): SplitGeneration | undefined {
  if (!isObject(value) || typeof value.row !== "string" || typeof value.text !== "string" ||
      !clockId(value.text) || !(value.basis instanceof Uint8Array) || !Array.isArray(value.ranges)) return;
  const ranges: SplitRange[] = [];
  for (const range of value.ranges as unknown[]) {
    if (!isObject(range) || typeof range.client !== "number" || typeof range.clock !== "number" ||
        typeof range.length !== "number" || !Number.isSafeInteger(range.client) || range.client < 0 ||
        !Number.isSafeInteger(range.clock) || range.clock < 0 || !Number.isSafeInteger(range.length) ||
        range.length <= 0 || !Number.isSafeInteger(range.clock + range.length)) return;
    ranges.push({ client: range.client, clock: range.clock, length: range.length });
  }
  if (ranges.length) return { row: value.row, text: value.text, basis: value.basis, ranges };
}

function inSplitTail(split: SplitGeneration, id: Y.ID): boolean {
  return split.ranges.some(range => range.client === id.client &&
    range.clock <= id.clock && id.clock < range.clock + range.length);
}

/** Only a tail moved into a new row invalidates an append. A character
 * deleted in place (for example punctuation) still has a useful position.
 * Record the source text's incarnation and actual Yjs clock intervals, not
 * just the last visible character (which may have been a peer continuation).
 */
function recordSplit(doc: Y.Doc, before: Json | undefined, after: Json | undefined): ExactDraftTextEdit | undefined {
  const old = draftBlocks(before), next = draftBlocks(after);
  if (!old || !next || next.length <= old.length) return;
  const byId = new Map(old.map(row => [row.id, row]));
  const added = next.filter(row => row.type === "narration" && !byId.has(row.id));
  let edit: ExactDraftTextEdit | undefined;
  for (const row of next) {
    const prior = byId.get(row.id), source = prior?.text, head = row.text;
    if (!prior || typeof row.id !== "string" || typeof source !== "string" ||
        typeof head !== "string" || !source.startsWith(head)) continue;
    const text = findDraftRowText(doc, row.id);
    if (!text) continue;
    const tail = source.slice(head.length).trim();
    if (!tail || !added.some(part => typeof part.text === "string" && part.text.trim() === tail)) continue;
    // Retain the old conservative refusal markers even for a legacy snapshot
    // whose moved-token identity cannot be verified. They never authorize a
    // relocation or deletion.
    const anchor = characterKey(text, source.length - 1);
    if (anchor) doc.getMap("vera-splits").set(anchor, true);
    let last = text._start;
    while (last?.right) last = last.right;
    if (last?.deleted) doc.getMap("vera-splits").set(idKey(last.lastId), true);
    if (prior.type !== "narration" || row.type !== "narration" ||
        !consistentTokens(source, prior.tokens) || !consistentTokens(head, row.tokens)) continue;
    const tokens = prior.tokens, headTokens = row.tokens;
    const candidates = added.filter(part => typeof part.text === "string" &&
      source.slice(head.length).trimStart() === part.text && consistentTokens(part.text, part.tokens) &&
      sameJson(tokens.map(token => token.id),
        [...headTokens, ...part.tokens].map(token => token.id)));
    if (candidates.length !== 1 || !row.tokens.length || row.tokens.length >= tokens.length) continue;
    if (!text._item || text.toJSON() !== source) continue;
    const ranges: SplitRange[] = [];
    let offset = 0;
    for (let item = text._start; item; item = item.right) {
      if (!item.countable && !item.deleted) continue;
      const start = item.deleted ? (offset >= head.length ? 0 : item.length) : Math.max(0, head.length - offset);
      if (start < item.length) ranges.push({ client: item.id.client, clock: item.id.clock + start, length: item.length - start });
      if (!item.deleted) offset += item.length;
    }
    const key = idKey(Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)));
    doc.getMap(SPLIT_GENERATIONS).set(key, {
      row: row.id, text: idKey(text._item.id), basis: Y.encodeStateVector(doc), ranges,
    });
    edit = { target: text, rowId: row.id, startOffset: head.length, endOffset: source.length, insertedText: "" };
  }
  return edit;
}

const idKey = (id: Y.ID): string => `${id.client}:${id.clock}`;

type DecodedUpdate = ReturnType<typeof Y.decodeUpdate>;
// Outside the Undo scope. Each action keeps its own receipt even if another
// action restores and removes the same row before the next reconnect.
export function guardRemoval(doc: Y.Doc, rows: string[]): void {
  if (!rows.length) return;
  const key = idKey(Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)));
  const target = rows.length === 1 ? { rowId: rows[0]! } : { rowIds: rows };
  doc.getMap("vera-remove-row").set(key, { ...target, seen: Y.encodeStateVector(doc) });
}

export function undoRemovalRow(doc: Y.Doc, item: Y.Item): string | undefined {
  if (item.parentSub && !item.deleted && item.parent === savedRows(doc)) return item.parentSub;
}

function* visibleCharacters(row: YMap) {
  for (const field of ["text", "title"]) {
    const text = row.get(field);
    if (!(text instanceof Y.Text)) continue;
    for (let item = text._start; item; item = item.right) {
      if (!item.deleted && item.countable) yield item.lastId;
    }
  }
}

// Check the locked, pre-merge text, including transient removals (Join then
// Undo) and the destination shortened by Undo Join. Clocks are exclusive.
export function checkRowRemovals(doc: Y.Doc, update: DecodedUpdate): () => Set<number> {
  const rows = savedRows(doc);
  const checked = new Set<string>();
  for (const item of update.structs) {
    if (!(item instanceof Y.Item) || (item.parent as unknown) !== "vera-remove-row" ||
        item.id.clock < Y.getState(doc.store, item.id.client)) continue;
    const guard: unknown = item.content.getContent()[0];
    if (!isObject(guard) || !(guard.seen instanceof Uint8Array)) {
      throw new Error("Missing removal state vector");
    }
    const rowIds: unknown[] = Array.isArray(guard.rowIds) ? guard.rowIds : [guard.rowId];
    const seen = Y.decodeStateVector(guard.seen);
    for (const rowId of rowIds) {
      if (typeof rowId !== "string") throw new Error("Missing removal row ID");
      const row = rows?.get(rowId);
      if (!(row instanceof Y.Map)) continue;
      for (const id of visibleCharacters(row)) {
        if (id.clock >= (seen.get(id.client) ?? 0)) throw new Error("Unseen writing in removed row");
      }
      checked.add(rowId);
    }
  }

  // A legacy or incomplete update can omit a receipt. Preserve authors
  // before Yjs collects deleted text, then compare actual membership.
  // Stash moves retain the same entry in the shared blocks map.
  const unguarded = new Map<string, Set<number>>();
  if (update.ds.clients.size) rows?.forEach((row, key) => {
    if (checked.has(key) || !(row instanceof Y.Map)) return;
    const writers = new Set<number>();
    for (const id of visibleCharacters(row)) writers.add(id.client);
    if (writers.size) unguarded.set(key, writers);
  });
  return () => {
    const remaining = savedRows(doc);
    const missing = new Set<number>();
    for (const [key, writers] of unguarded) {
      if (!remaining?.has(key)) for (const client of writers) missing.add(client);
    }
    return missing;
  };
}

function newSplitGenerations(update: DecodedUpdate): [Y.ID, SplitGeneration][] {
  const result: [Y.ID, SplitGeneration][] = [];
  for (const item of update.structs) {
    if (!(item instanceof Y.Item) || (item.parent as unknown) !== SPLIT_GENERATIONS) continue;
    const split = splitGeneration(item.content.getContent()[0]);
    if (split && item.parentSub === idKey(item.id)) result.push([item.id, split]);
  }
  return result;
}

function sees(basis: Map<number, number>, id: Y.ID): boolean {
  return id.clock < (basis.get(id.client) ?? 0);
}

/** Refuse a split delivered second if the accepted source has an unseen
 * continuation in the tail being removed. Never delete or relocate its
 * author's items just to make the split converge. */
export function splitConflictsWithAccepted(doc: Y.Doc, update: DecodedUpdate): boolean {
  for (const receipt of update.structs) {
    if (!(receipt instanceof Y.Item) || (receipt.parent as unknown) !== SPLIT_GENERATIONS) continue;
    const id = receipt.id;
    if (id.clock < Y.getState(doc.store, id.client)) continue;
    const split = splitGeneration(receipt.content.getContent()[0]);
    if (!split || receipt.parentSub !== idKey(id)) return true;
    const basis = Y.decodeStateVector(split.basis);
    if ((basis.get(id.client) ?? 0) !== id.clock || !sees(basis, clockId(split.text)!) ||
        split.ranges.some(range => !sees(basis, Y.createID(range.client, range.clock + range.length - 1)))) return true;
    const text = findDraftRowText(doc, split.row);
    if (!text?._item || idKey(text._item.id) !== split.text) continue;
    let moved = false;
    for (let item = text._start; item; item = item.right) {
      if (inSplitTail(split, item.id) || inSplitTail(split, item.lastId)) moved = true;
      if (!item.deleted && item.countable && !sees(basis, item.lastId) &&
          (moved || item.origin && inSplitTail(split, item.origin))) return true;
    }
  }
  return false;
}

/** A merged update can carry a string and a DeleteSet covering only
 * part of it. Check the whole new interval, not just its first/last key. */
function hasLiveAppend(item: Y.Item, update: DecodedUpdate, known: number): boolean {
  const end = item.id.clock + item.length;
  let cursor = Math.max(item.id.clock, known);
  if (cursor >= end) return false;
  for (const range of update.ds.clients.get(item.id.client) ?? []) {
    if (range.clock > cursor) return true;
    cursor = Math.max(cursor, range.clock + range.len);
    if (cursor >= end) return false;
  }
  return true;
}

export function lostAppendAnchor(doc: Y.Doc, update: DecodedUpdate, incoming?: DecodedUpdate,
  skipKnown = !incoming): boolean {
  const splits = doc.getMap("vera-splits");
  const generations = incoming ? newSplitGenerations(incoming) :
    [...doc.getMap(SPLIT_GENERATIONS)].flatMap(([key, value]) => {
      const id = clockId(key), split = splitGeneration(value);
      return id && split ? [[id, split] as [Y.ID, SplitGeneration]] : [];
    });
  if (!generations.length && (incoming ? !incoming.structs.some(item =>
    item instanceof Y.Item && (item.parent as unknown) === "vera-splits") : !splits.size)) return false;
  const backspaced = new Map<string, Y.Item>();
  const intentional = new Set<string>();
  const bases = new Map<string, Map<number, number>>();
  for (const part of update.structs) {
    if (!(part instanceof Y.Item)) continue;
    if ((part.parent as unknown) === "vera-after-split" && part.parentSub) intentional.add(part.parentSub);
    if ((part.parent as unknown) === APPEND_BASIS && part.parentSub) {
      const basis: unknown = part.content.getContent()[0];
      if (basis instanceof Uint8Array) bases.set(part.parentSub, Y.decodeStateVector(basis));
    }
    if (part.origin && !part.rightOrigin && Y.isDeleted(update.ds, part.id)) backspaced.set(idKey(part.lastId), part);
  }
  return update.structs.some(item => {
    if (!(item instanceof Y.Item) || !(item.content instanceof Y.ContentString) ||
        !hasLiveAppend(item, update, skipKnown ? Y.getState(doc.store, item.id.client) : 0)) return false;
    if (item.rightOrigin) {
      // Only the reverse client check (a pending local split) defers a peer
      // insertion within the moved tail. The server's locked preflight decides
      // whether to refuse; applying it now could corrupt the recovery copy.
      return !!incoming && skipKnown && generations.some(([, split]) =>
        inSplitTail(split, item.rightOrigin!) || !!item.origin && inSplitTail(split, item.origin));
    }
    if (!item.origin) return false;
    // Follow a run of offline typos back to the shared end of the row.
    let append = item;
    while (append.origin) {
      const key = idKey(append.origin), insertion = idKey(append.id);
      const basis = bases.get(insertion);
      const matching = generations.filter(([, split]) => inSplitTail(split, append.origin!));
      if (matching.some(([generation]) => !basis || !sees(basis, generation))) return true;
      // A legacy boolean can only exempt legacy markers, never an unseen
      // generation on an anchor that was already used for an earlier split.
      if (!matching.length && !intentional.has(insertion) &&
          (incoming ? incoming.structs.some(marker => marker instanceof Y.Item &&
            (marker.parent as unknown) === "vera-splits" && marker.parentSub === key)
            : splits.has(key) && append.origin.clock < Y.getState(doc.store, append.origin.client) &&
              Y.getItem(doc.store, append.origin).deleted)) return true;
      const earlier = backspaced.get(key);
      if (!earlier || earlier.id.client !== append.id.client || earlier.id.clock >= append.id.clock) break;
      append = earlier;
    }
    return false;
  });
}

const JOIN_ACTIONS = "vera-join-actions";
const JOIN_ACCEPTED = "vera-join-accepted";
const JOIN_TOUCHES = "vera-join-touches";

// The action's copy is one half-open UTF-16 clock interval. Row IDs alone
// are insufficient: Undo and split/rejoin can recreate the same row or token.
interface JoinCopy {
  source: string;
  destination: string;
  sourceItem: string;
  destinationItem: string;
  client: number;
  clock: number;
  length: number;
  separator: string;
  anchor: string | null;
  firstToken: string;
  tokenOffset: number;
  action: string;
  basis: Uint8Array;
}

interface AcceptedJoin { copy: JoinCopy; last: string }

function clockId(value: unknown): Y.ID | undefined {
  if (typeof value !== "string" || !/^\d+:\d+$/u.test(value)) return;
  const [client, clock] = value.split(":").map(Number);
  if (Number.isSafeInteger(client) && Number.isSafeInteger(clock)) return Y.createID(client!, clock!);
}

function joinCopy(value: unknown): JoinCopy | undefined {
  if (!isObject(value)) return;
  const { source, destination, sourceItem, destinationItem, client, clock, length, separator, anchor, firstToken, tokenOffset,
    action, basis } = value;
  if (typeof source !== "string" || typeof destination !== "string" || source === destination ||
      !clockId(sourceItem) || !clockId(destinationItem) || sourceItem === destinationItem ||
      typeof client !== "number" || !Number.isSafeInteger(client) || client < 0 ||
      typeof clock !== "number" || !Number.isSafeInteger(clock) || clock < 0 ||
      typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0 ||
      !Number.isSafeInteger(clock + length) || typeof separator !== "string" || !["", "\n", " "].includes(separator) ||
      anchor !== null && !clockId(anchor) || typeof firstToken !== "string" ||
      typeof tokenOffset !== "number" || !Number.isSafeInteger(tokenOffset) || tokenOffset < separator.length || tokenOffset >= length ||
      typeof action !== "string" || !clockId(action) || !(basis instanceof Uint8Array)) return;
  return { source, destination, sourceItem: sourceItem as string, destinationItem: destinationItem as string,
    client, clock, length, separator, anchor: anchor as string | null, firstToken, tokenOffset, action, basis };
}

function rowItem(doc: Y.Doc, rowId: string): Y.Item | undefined {
  return savedRows(doc)?._map.get(rowId);
}

function draftBlocks(document: Json | undefined): JsonObject[] | undefined {
  if (isObject(document) && isObject(document.activeDraft) && keyable(document.activeDraft.blocks)) return document.activeDraft.blocks;
}

interface PlannedJoin {
  copy: Omit<JoinCopy, "client" | "clock" | "anchor" | "action">;
  edit: ExactDraftTextEdit;
  beforeClock: number;
}

/** Recognize only an exact whole-row append with the actual moved token IDs.
 * Supply its exact splice, so repeated prose cannot cause a diff to choose a
 * different insertion point. Other moves continue to use the old path. */
function planJoinCopy(doc: Y.Doc, before: Json | undefined, after: Json | undefined): PlannedJoin | undefined {
  const old = draftBlocks(before), next = draftBlocks(after);
  if (!old || !next || old.length !== next.length + 1) return;
  const nextById = new Map(next.map(row => [row.id, row]));
  const removed = old.filter(row => !nextById.has(row.id));
  if (removed.length !== 1) return;
  const source = removed[0]!, destination = old[old.indexOf(source) - 1];
  if (!destination || source.type !== "narration" || destination.type !== "narration" ||
      typeof source.id !== "string" || typeof destination.id !== "string" ||
      typeof source.text !== "string" || typeof destination.text !== "string" ||
      !consistentTokens(source.text, source.tokens) || !consistentTokens(destination.text, destination.tokens) ||
      !source.tokens.length || !destination.text.length) return;
  const grown = nextById.get(destination.id);
  if (!grown || typeof grown.text !== "string" || !consistentTokens(grown.text, grown.tokens)) return;
  const sourceValue = source.text, destinationValue = destination.text;
  const separator = ["\n", "", " "].find(seam => grown.text === destinationValue + seam + sourceValue);
  if (separator === undefined || !sameJson(grown.tokens.map(token => token.id),
      [...destination.tokens, ...source.tokens].map(token => token.id))) return;
  const from = rowItem(doc, source.id), to = rowItem(doc, destination.id);
  const target = findDraftRowText(doc, destination.id), sourceText = findDraftRowText(doc, source.id);
  if (!from || from.deleted || !to || to.deleted || !target || !sourceText ||
      target.toJSON() !== destination.text || sourceText.toJSON() !== source.text) return;
  return {
    copy: { source: source.id, destination: destination.id, sourceItem: idKey(from.id), destinationItem: idKey(to.id),
      separator, length: separator.length + source.text.length, firstToken: source.tokens[0]!.id,
      tokenOffset: separator.length + source.tokens[0]!.startOffset, basis: Y.encodeStateVector(doc) },
    edit: { rowId: destination.id, target, startOffset: destination.text.length, endOffset: destination.text.length,
      insertedText: separator + source.text },
    beforeClock: Y.getState(doc.store, doc.clientID),
  };
}

function recordJoinCopy(doc: Y.Doc, plan: PlannedJoin): void {
  const { copy, edit } = plan;
  const removed = rowItem(doc, copy.source);
  if (!removed?.deleted || idKey(removed.id) !== copy.sourceItem) return;
  const first = clockId(characterKey(edit.target, edit.startOffset));
  const last = characterKey(edit.target, edit.startOffset + copy.length - 1);
  if (!first || !last || first.client !== doc.clientID || first.clock < plan.beforeClock ||
      last !== idKey(Y.createID(first.client, first.clock + copy.length - 1)) ||
      edit.target.toJSON().slice(edit.startOffset) !== edit.insertedText) return;
  const item = Y.getItem(doc.store, first);
  if (!(item instanceof Y.Item) || item.id.clock !== first.clock || item.parent !== edit.target) return;
  const action = idKey(Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)));
  doc.getMap(JOIN_ACTIONS).set(last, { ...copy, client: first.client, clock: first.clock, action,
    anchor: item.origin ? idKey(item.origin) : null });
}

const joinTail = (copy: JoinCopy): string => idKey(Y.createID(copy.client, copy.clock + copy.length - 1));

interface JoinTouch { copy: string; client: number; clock: number; length: number }

function joinTouch(value: unknown): JoinTouch | undefined {
  if (!isObject(value)) return;
  const { copy, client, clock, length } = value;
  if (typeof copy !== "string" || !clockId(copy) ||
      typeof client !== "number" || !Number.isSafeInteger(client) || client < 0 ||
      typeof clock !== "number" || !Number.isSafeInteger(clock) || clock < 0 ||
      typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0 || !Number.isSafeInteger(clock + length)) return;
  return { copy, client, clock, length };
}

// Build a row-local index only when move history changes, not on every key.
// No per-character receipts: a deletion records only its actual overlapping
// clock intervals. If the host already discarded that copy, a later edit
// must be refused rather than silently acknowledged against tombstones.
type JoinRowIndex = Map<number, JoinCopy[]>;
const joinIndexes = new WeakMap<Y.Doc, { dirty: boolean; rows: Map<string, JoinRowIndex> }>();
function rowJoinCopies(doc: Y.Doc, row: Y.Item): JoinRowIndex | undefined {
  const actions = doc.getMap(JOIN_ACTIONS);
  let index = joinIndexes.get(doc);
  if (!index) {
    const created = { dirty: true, rows: new Map<string, JoinRowIndex>() };
    actions.observe(() => { created.dirty = true; });
    joinIndexes.set(doc, index = created);
  }
  if (index.dirty) {
    index.rows.clear();
    for (const value of actions.values()) {
      const copy = joinCopy(value);
      if (!copy) continue;
      const row = index.rows.get(copy.destinationItem) ?? new Map<number, JoinCopy[]>();
      const list = row.get(copy.client) ?? [];
      list.push(copy);
      row.set(copy.client, list);
      index.rows.set(copy.destinationItem, row);
    }
    for (const row of index.rows.values()) for (const list of row.values()) list.sort((a, b) => a.clock - b.clock);
    index.dirty = false;
  }
  return index.rows.get(idKey(row.id));
}

function* intersectingCopies(copies: JoinCopy[], start: number, end: number) {
  let low = 0, high = copies.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const copy = copies[middle]!;
    if (copy.clock + copy.length <= start) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < copies.length && copies[i]!.clock < end; i++) yield copies[i]!;
}

function recordJoinTouches(text: Y.Text, at: number, length: number): void {
  const doc = text.doc;
  const rowId: unknown = text.parent instanceof Y.Map ? text.parent.get("id") : undefined;
  if (!doc || typeof rowId !== "string") return;
  const row = rowItem(doc, rowId);
  if (!row) return;
  const copies = rowJoinCopies(doc, row);
  if (!copies?.size) return;
  let position = 0;
  for (let item = text._start; item && position < at + length; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const low = item.id.clock + Math.max(0, at - position);
    const high = item.id.clock + Math.min(item.length, at + length - position);
    const list = copies.get(item.id.client);
    if (list && low < high) for (const copy of intersectingCopies(list, low, high)) {
      const start = Math.max(low, copy.clock), end = Math.min(high, copy.clock + copy.length);
      if (start >= end) continue;
      const key = idKey(Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)));
      doc.getMap<JoinTouch>(JOIN_TOUCHES).set(key, { copy: joinTail(copy), client: copy.client, clock: start, length: end - start });
    }
    position += item.length;
  }
}

function touchCopy(doc: Y.Doc, item: Y.Item): JoinCopy | undefined {
  if ((item.parent as unknown) === JOIN_ACTIONS) return joinCopy(item.content.getContent()[0]);
  if ((item.parent as unknown) === JOIN_TOUCHES) {
    const touch = joinTouch(item.content.getContent()[0]);
    return touch && joinCopy(doc.getMap(JOIN_ACTIONS).get(touch.copy));
  }
  if (item.content instanceof Y.ContentString && item.origin && !item.rightOrigin)
    return joinCopy(doc.getMap(JOIN_ACTIONS).get(idKey(item.origin)));
}

/** Keep an unsaved version intact until the host decides an overlapping
 * Join. This includes later typing/deletions on an already submitted copy. */
export function overlappingJoin(doc: Y.Doc, pending: DecodedUpdate, incoming: DecodedUpdate): boolean {
  const affected = new Map<string, Set<string>>();
  for (const item of pending.structs) {
    if (!(item instanceof Y.Item)) continue;
    const copy = touchCopy(doc, item);
    if (!copy) continue;
    const keys = affected.get(copy.sourceItem) ?? new Set<string>();
    keys.add(copy.action);
    affected.set(copy.sourceItem, keys);
  }
  if (!affected.size) return false;
  return incoming.structs.some(item => {
    if (!(item instanceof Y.Item) || (item.parent as unknown) !== JOIN_ACTIONS) return false;
    const copy = joinCopy(item.content.getContent()[0]);
    if (!copy) return false;
    const actions = affected.get(copy.sourceItem);
    return !!actions && !actions.has(copy.action);
  });
}

interface VisibleJoinCopy {
  start: number;
  end: number;
  text: string;
  tailDeleted: boolean;
  interleaved: boolean;
}

/** Inspect the actual items, not a substring. A collected last character is
 * still an Item in the same Y.Text, but its ContentDeleted no longer holds
 * the character. Only the one terminal deletion is automatically repairable. */
function visibleJoinCopy(doc: Y.Doc, text: Y.Text, copy: JoinCopy): VisibleJoinCopy | undefined {
  const endClock = copy.clock + copy.length;
  if (endClock > Y.getState(doc.store, copy.client)) return;
  let tailDeleted = false;
  for (let clock = copy.clock; clock < endClock;) {
    const item = Y.getItem(doc.store, Y.createID(copy.client, clock));
    if (!(item instanceof Y.Item) || item.parent !== text ||
        (clock === copy.clock && (item.id.clock !== clock ||
          (item.origin ? idKey(item.origin) : null) !== copy.anchor))) return;
    const end = Math.min(endClock, item.id.clock + item.length);
    if (end <= clock) return;
    if (item.deleted) {
      if (clock !== endClock - 1 || end !== endClock) return;
      tailDeleted = true;
    } else if (!(item.content instanceof Y.ContentString)) return;
    clock = end;
  }
  let start: number | undefined, end = 0, position = 0, expectedClock = copy.clock;
  let value = "", interleaved = false;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const low = Math.max(copy.clock, item.id.clock), high = Math.min(endClock, item.id.clock + item.length);
    if (item.id.client === copy.client && low < high) {
      if (!(item.content instanceof Y.ContentString) || low !== expectedClock) return;
      const at = position + low - item.id.clock;
      if (start === undefined) start = at;
      else if (at !== end) interleaved = true;
      end = at + high - low;
      value += item.content.str.slice(low - item.id.clock, high - item.id.clock);
      expectedClock = high;
    }
    position += item.length;
  }
  if (start === undefined || expectedClock !== endClock - Number(tailDeleted)) return;
  return { start, end, text: value, tailDeleted, interleaved };
}

function sameJoinSource(a: JoinCopy, b: JoinCopy): boolean {
  return a.source === b.source && a.sourceItem === b.sourceItem && a.destination === b.destination &&
    a.destinationItem === b.destinationItem && a.length === b.length && a.separator === b.separator &&
    a.anchor === b.anchor && a.firstToken === b.firstToken && a.tokenOffset === b.tokenOffset;
}

/** Snapshot the locked pre-merge proof, and protect the server's accepted
 * receipt map from client writes. A refusal aborts the entire update. */
export function prepareJoinCopies(doc: Y.Doc, update: DecodedUpdate, previous: Json | undefined) {
  const accepted = doc.getMap<AcceptedJoin>(JOIN_ACCEPTED);
  const rows = draftBlocks(previous);
  const actions: { copy: JoinCopy; prior: AcceptedJoin | undefined; source: JsonObject | undefined;
    sourceAlreadyRemoved: boolean; oldVisible: VisibleJoinCopy | undefined }[] = [];
  const receipts = doc.getMap(JOIN_ACTIONS);
  const touches: JoinTouch[] = [];
  const newCopies = new Map<string, JoinCopy>();
  const continuations: { id: Y.ID; copy: JoinCopy; prior: AcceptedJoin }[] = [];
  for (const item of update.structs) {
    if (!(item instanceof Y.Item) || item.id.clock < Y.getState(doc.store, item.id.client)) continue;
    if ((item.parent as unknown) === JOIN_TOUCHES) {
      const touch = joinTouch(item.content.getContent()[0]);
      if (!touch || item.parentSub !== idKey(item.id) ||
          !update.ds.clients.get(touch.client)?.some(range => range.clock <= touch.clock &&
            range.clock + range.len >= touch.clock + touch.length)) throw new Error("Invalid Join edit identity");
      touches.push(touch);
      continue;
    }
    if ((item.parent as unknown) !== JOIN_ACTIONS) {
      if (item.content instanceof Y.ContentString && item.origin && !item.rightOrigin && !Y.isDeleted(update.ds, item.id)) {
        const copy = joinCopy(receipts.get(idKey(item.origin)));
        const prior = copy && accepted.get(copy.sourceItem);
        if (copy && prior && prior.copy.action !== copy.action) continuations.push({ id: item.id, copy, prior });
      }
      continue;
    }
    const copy = joinCopy(item.content.getContent()[0]);
    if (!copy || item.parentSub !== joinTail(copy) || copy.action !== idKey(item.id) || copy.client !== item.id.client ||
        copy.clock < Y.getState(doc.store, copy.client) || copy.clock + copy.length > item.id.clock ||
        !Y.isDeleted(update.ds, clockId(copy.sourceItem)!)) throw new Error("Invalid Join copy identity");
    const basis = Y.decodeStateVector(copy.basis);
    const sourceId = clockId(copy.sourceItem)!, destinationId = clockId(copy.destinationItem)!;
    if (sourceId.clock >= (basis.get(sourceId.client) ?? 0) || destinationId.clock >= (basis.get(destinationId.client) ?? 0) ||
        copy.clock < (basis.get(copy.client) ?? 0)) throw new Error("Invalid Join action basis");
    const prior = accepted.get(copy.sourceItem);
    const previousAction = prior && clockId(prior.copy.action);
    if (previousAction && previousAction.clock < (basis.get(previousAction.client) ?? 0))
      throw new Error("Join action already seen");
    const from = rowItem(doc, copy.source), to = rowItem(doc, copy.destination);
    const source = from && !from.deleted && idKey(from.id) === copy.sourceItem
      ? rows?.find(row => row.id === copy.source) : undefined;
    const text = to && !to.deleted && idKey(to.id) === copy.destinationItem ? findDraftRowText(doc, copy.destination) : undefined;
    const oldVisible = prior && text && sameJoinSource(prior.copy, copy) ? visibleJoinCopy(doc, text, prior.copy) : undefined;
    if (newCopies.has(joinTail(copy))) throw new Error("Duplicate Join action identity");
    newCopies.set(joinTail(copy), copy);
    actions.push({ copy, prior, source, sourceAlreadyRemoved: !!from?.deleted && idKey(from.id) === copy.sourceItem, oldVisible });
  }
  for (const touch of touches) {
    const known = joinCopy(receipts.get(touch.copy));
    const copy = known ?? newCopies.get(touch.copy);
    if (!copy || copy.client !== touch.client || touch.clock < copy.clock ||
        touch.clock + touch.length > copy.clock + copy.length) throw new Error("Unproven Join edit interval");
    const prior = known && accepted.get(copy.sourceItem);
    if (prior && prior.copy.action !== copy.action) throw new Error("Edit to a discarded Join copy");
  }
  let altered = false, observing = true;
  const observe = () => { altered = true; };
  accepted.observe(observe);
  const close = () => { if (observing) { accepted.unobserve(observe); observing = false; } };
  return {
    close,
    correct: (): ((id: Y.ID) => boolean) => {
      close();
      if (altered) throw new Error("Client changed accepted Join identities");
      const handled: JoinCopy[] = [];
      for (const { id, copy, prior } of continuations) {
        const text = findDraftRowText(doc, copy.destination);
        const kept = text && visibleJoinCopy(doc, text, prior.copy);
        const at = Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, null, id), doc);
        if (!kept || at?.type !== text || at.index < kept.end) throw new Error("Continuation of a discarded Join would move");
      }
      for (const { copy, prior, source, sourceAlreadyRemoved, oldVisible } of actions) {
        const from = rowItem(doc, copy.source), to = rowItem(doc, copy.destination);
        const text = to && !to.deleted && idKey(to.id) === copy.destinationItem ? findDraftRowText(doc, copy.destination) : undefined;
        // An undone or locally recreated row is not another copy of this move.
        if (!from?.deleted || idKey(from.id) !== copy.sourceItem || !text) {
          if (prior) throw new Error("Join row incarnation changed");
          continue;
        }
        const added = visibleJoinCopy(doc, text, copy);
        const seeds: unknown = text.parent instanceof Y.Map ? text.parent.get(TOKEN_SEEDS) : undefined;
        const seeded = seeds instanceof Y.Map && seeds.get(idKey(Y.createID(copy.client, copy.clock + copy.tokenOffset))) === copy.firstToken;
        const origin = copy.anchor === null ? undefined : clockId(copy.anchor);
        const originItem = origin && origin.clock < Y.getState(doc.store, origin.client) ? Y.getItem(doc.store, origin) : undefined;
        if (copy.anchor !== null && (!(originItem instanceof Y.Item) || originItem.parent !== text)) {
          if (prior) throw new Error("Join anchor changed");
          continue;
        }
        if (!prior) {
          if (sourceAlreadyRemoved) throw new Error("Repeated Join lacks a validated first copy");
          // A local edit before Join in the same batch may not exist in the
          // pre-merge snapshot. Do not certify a receipt we cannot verify.
          if (!source || typeof source.text !== "string" || !consistentTokens(source.text, source.tokens) ||
              source.tokens[0]?.id !== copy.firstToken || source.tokens[0]?.startOffset !== copy.tokenOffset - copy.separator.length ||
              !added || !seeded) continue;
          const original = copy.separator + source.text;
          const last = original.slice(-1);
          if (original.length !== copy.length || added.text + (added.tailDeleted ? last : "") !== original) continue;
          accepted.set(copy.sourceItem, { copy, last });
          // Leave the proven legacy first-Join recording path intact.
          continue;
        }
        // Both independently authored copies must be present in the same
        // destination, with the exact same original move. A previously
        // changed or missing copy is never permission to delete the other.
        const old = visibleJoinCopy(doc, text, prior.copy);
        if (!sameJoinSource(prior.copy, copy) || !oldVisible || !old || !added || !seeded ||
            old.tailDeleted !== oldVisible.tailDeleted || old.text !== oldVisible.text ||
            old.text + (old.tailDeleted ? prior.last : "") !== added.text + (added.tailDeleted ? prior.last : "") ||
            old.tailDeleted && added.tailDeleted || old.interleaved && added.interleaved ||
            old.start < added.end && added.start < old.end) throw new Error("Ambiguous repeated Join");
        const keepOld = old.tailDeleted || old.interleaved ||
          (!added.tailDeleted && !added.interleaved && old.start < added.start);
        const keep = keepOld ? old : added, discard = keepOld ? added : old;
        if (discard.tailDeleted || discard.interleaved ||
            // Removing an earlier copy must not strand its continuation
            // before the surviving paragraph.
            discard.start < keep.start && discard.end !== keep.start) throw new Error("Join continuation would move");
        text.delete(discard.start, discard.end - discard.start);
        const kept = keepOld ? prior.copy : copy;
        accepted.set(copy.sourceItem, { copy: kept, last: prior.last });
        // Maintain the old-client lookup for an intact canonical copy.
        const key = derivedUuid(JSON.stringify([copy.destination, copy.firstToken,
          keep.text + (keep.tailDeleted ? prior.last : "")]));
        const legacy = doc.getMap<{ source: string; client: number; clock: number; start: Y.ID }>("vera-joins");
        const existing = legacy.get(key);
        if (existing && existing.source === copy.source && idKey(Y.createID(existing.client, existing.clock)) === copy.sourceItem)
          legacy.set(key, { ...existing, start: Y.createID(kept.client, kept.clock) });
        handled.push(copy);
      }
      return id => handled.some(copy => id.client === copy.client && id.clock >= copy.clock && id.clock < copy.clock + copy.length);
    },
  };
}

/** Record the deleted row incarnation and the exact paragraph revision in the
 * shared state. A delayed second Join still names both even after more typing.
 * The receiving row's current wording is deliberately not part of the key. */
export function discardRepeatedJoin(doc: Y.Doc, previous: Json | undefined, id: Y.ID,
  deleted: ReturnType<typeof Y.createDeleteSet>): void {
  if (Y.getState(doc.store, id.client) <= id.clock) return;
  const item = Y.getItem(doc.store, id);
  if (!(item instanceof Y.Item) || item.deleted || item.id.clock !== id.clock ||
      !(item.content instanceof Y.ContentString) || !(item.parent instanceof Y.Text)) return;
  const text = item.parent, row = text.parent;
  if (!(row instanceof Y.Map) || row.get("type") !== "narration" || row.get("text") !== text) return;
  const seeds: unknown = row.get(TOKEN_SEEDS);
  if (!(seeds instanceof Y.Map)) return;
  // Typing inside the moved paragraph splits the original insertion in
  // document order. Its pieces still occupy consecutive client clocks.
  let insert = item.content.str;
  while (id.clock + insert.length < Y.getState(doc.store, id.client)) {
    const piece = Y.getItem(doc.store, Y.createID(id.client, id.clock + insert.length));
    if (!(piece instanceof Y.Item) || piece.parent !== text || piece.deleted ||
        !(piece.content instanceof Y.ContentString) || piece.origin?.client !== id.client ||
        piece.origin.clock !== piece.id.clock - 1) break;
    insert += piece.content.str;
  }
  const first = insert.search(/[^\s[\]]/u);
  if (first < 0) return;
  const seed = (offset: number): unknown => seeds.get(`${id.client}:${id.clock + offset}`);
  const tokenId = seed(first);
  if (typeof tokenId !== "string" || !isObject(previous) || !isObject(previous.activeDraft) ||
      !keyable(previous.activeDraft.blocks)) return;
  const joins = doc.getMap<{ source: string; client: number; clock: number; start: Y.ID }>("vera-joins");
  const key = derivedUuid(JSON.stringify([row.get("id"), tokenId, insert]));
  const prior = joins.get(key);
  const blocks = row.parent;
  if (!(blocks instanceof Y.Map)) return;
  // A saved split can reuse every token ID. Prefer the row being
  // removed now over any historical deletion carried by a reconnect.
  const source = previous.activeDraft.blocks.find(block => block.type === "narration" &&
    typeof block.text === "string" && insert.trim() === block.text.trim() &&
    consistentTokens(block.text, block.tokens) && block.tokens[0]?.id === tokenId);
  if (source && typeof source.id === "string") {
    const removed = blocks._map.get(source.id);
    if (removed && removed.deleted && Y.isDeleted(deleted, removed.id))
      joins.set(key, { source: source.id, client: removed.id.client, clock: removed.id.clock, start: id });
    return;
  }
  const original = prior && blocks._map.get(prior.source);
  if (!prior || original?.id.client !== prior.client || original.id.clock !== prior.clock || !Y.isDeleted(deleted, original.id)) return;
  const before = previous.activeDraft.blocks.find(block => block.id === row.get("id"));
  if (!before || typeof before.text !== "string") return;
  const position = (start: Y.ID) =>
    Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, null, start), doc);
  const live = text.toJSON();
  function visible(start: Y.ID, value: string) {
    const at = position(start);
    if (at?.type !== text || live.slice(at.index, at.index + value.length) !== value ||
        characterKey(text, at.index) !== idKey(start) ||
        characterKey(text, at.index + value.length - 1) !== idKey(Y.createID(start.client, start.clock + value.length - 1))) return;
    return at.index;
  }
  const old = visible(prior.start, insert);
  const added = visible(id, insert);
  if (added !== undefined && live.slice(0, added) + live.slice(added + insert.length) === before.text) {
    if (old === undefined) throw new Error("The previously joined paragraph changed.");
    text.delete(added, insert.length);
  } else if (old !== undefined) {
    // Keep extra typing, even between the separator and the first word.
    // If the paragraph itself changed, leave both versions visible.
    const paragraph = insert.trimStart();
    if (visible(Y.createID(id.client, id.clock + insert.length - paragraph.length), paragraph) === undefined) return;
    text.delete(old, insert.length);
    joins.set(key, { ...prior, start: id });
  }
}

/** Observe the visible Draft row affected by the current Yjs transaction. */
export function observeDraftRowEdit(doc: Y.Doc, edited: (rowId: string) => void, stashChanged: () => void): () => void {
  const root = doc.getMap(ROOT_KEY);
  const observe = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    if (events.some(event => event.path[0] === "document" &&
        (event.path[1] === "stash" || (event.path.length === 1 && event.changes.keys.has("stash"))))) {
      stashChanged();
    }
    for (const event of events) {
      const [document, draft, blocks, rowId] = event.path;
      if (document !== "document" || draft !== "activeDraft" || blocks !== "blocks") continue;
      const candidates = typeof rowId === "string" ? [rowId] : event.changes.keys.keys();
      for (const id of candidates) {
        const row = findDraftRow(doc, id);
        if (row && row.get("type") !== "section") { edited(id); return; }
      }
    }
  };
  root.observeDeep(observe);
  return () => root.unobserveDeep(observe);
}

// ---- applying a JSON change to Yjs ------------------------------------------

function isSurrogatePair(text: string, index: number): boolean {
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

type TextEdit = { at: number; remove: number; insert: string };
export type DraftTextEdit = { rowId: string; startOffset: number; endOffset: number; insertedText: string };
type ExactDraftTextEdit = DraftTextEdit & { target: Y.Text };

/**
 * The character edits that turn `before` into `after`, last first. Typing in
 * two places gives two small edits rather than one big replacement, so other
 * people's concurrent typing in between is left alone.
 */
function textEdits(before: string, after: string): TextEdit[] {
  let prefix = 0;
  const limit = Math.min(before.length, after.length);
  while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
  if (prefix > 0 && (isSurrogatePair(before, prefix) || isSurrogatePair(after, prefix))) prefix -= 1;
  let suffix = 0;
  while (suffix < limit - prefix &&
      before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  if (suffix > 0 && (isSurrogatePair(before, before.length - suffix) ||
      isSurrogatePair(after, after.length - suffix))) suffix -= 1;
  const a = Array.from(before.slice(prefix, before.length - suffix));
  const b = Array.from(after.slice(prefix, after.length - suffix));
  if (!a.length && !b.length) return [];
  const whole: TextEdit[] = [{ at: prefix, remove: a.join("").length, insert: b.join("") }];
  if (!a.length || !b.length || a.length * b.length > 4_000_000) return whole;
  // Longest common subsequence over code points (never splits a surrogate pair).
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + j + 1]! + 1
        : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const edits: TextEdit[] = [];
  let i = 0, j = 0, at = prefix;
  let open: TextEdit | undefined;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      open = undefined;
      at += a[i]!.length;
      i += 1; j += 1;
      continue;
    }
    if (!open) edits.push(open = { at, remove: 0, insert: "" });
    if (j < b.length && (i === a.length || table[i * width + j + 1]! >= table[(i + 1) * width + j]!)) {
      open.insert += b[j]!;
      j += 1;
    } else {
      open.remove += a[i]!.length;
      at += a[i]!.length;
      i += 1;
    }
  }
  return edits.reverse();
}

function insertText(text: Y.Text, at: number, value: string): void {
  const doc = text.doc;
  const clock = doc && at === text.length ? Y.getState(doc.store, doc.clientID) : undefined;
  const basis = doc && clock !== undefined && doc.getMap(SPLIT_GENERATIONS).size ? Y.encodeStateVector(doc) : undefined;
  text.insert(at, value);
  if (!doc || clock === undefined) return;
  // Yjs can use the deleted tail as the left neighbour even when the writer
  // saw the split and deliberately typed at the end of the shorter row.
  const origin = Y.getItem(doc.store, Y.createID(doc.clientID, clock)).origin;
  if (origin && basis && [...doc.getMap(SPLIT_GENERATIONS).values()].some(value => {
    const split = splitGeneration(value);
    return split && inSplitTail(split, origin);
  })) doc.getMap(APPEND_BASIS).set(`${doc.clientID}:${clock}`, basis);
  if (origin && doc.getMap("vera-splits").has(`${origin.client}:${origin.clock}`))
    doc.getMap("vera-after-split").set(`${doc.clientID}:${clock}`, true);
}

/**
 * Apply the edits that turn `before` into `after`. If the live text has moved
 * on from `before` (a save made against an older copy), the new characters
 * are still inserted, but text that is no longer where it was is left alone:
 * nothing typed is ever removed on a guess.
 */
function spliceText(text: Y.Text, before: string, after: string, exact?: DraftTextEdit): void {
  const live = text.toJSON();
  if (exact && live === before) {
    const { startOffset, endOffset, insertedText } = exact;
    if (before.slice(0, startOffset) + insertedText + before.slice(endOffset) === after) {
      // Preserve positions inside repeated text, as supplied by the editor.
      if (endOffset > startOffset) {
        recordJoinTouches(text, startOffset, endOffset - startOffset);
        text.delete(startOffset, endOffset - startOffset);
      }
      if (insertedText) insertText(text, startOffset, insertedText);
      return;
    }
  }
  for (const edit of textEdits(before, after)) {
    let at = edit.at;
    let remove = edit.remove;
    const removed = before.slice(edit.at, edit.at + edit.remove);
    if (live !== before && live.slice(at, at + remove) !== removed) {
      // Not where it was: add the new text, remove nothing.
      at = Math.min(at, live.length);
      remove = 0;
    }
    if (remove) {
      recordJoinTouches(text, at, remove);
      text.delete(at, remove);
    }
    if (edit.insert) insertText(text, at, edit.insert);
  }
}

function applyFields(map: YMap, before: JsonObject, after: JsonObject, fields: ShapeFields, exact?: ExactDraftTextEdit): void {
  let touched = false;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!shareField(key, fields) || sameJson(before[key], after[key])) continue;
    if (key !== STASH_BUNDLE) touched = true;
    const shape = fields[key];
    if (shape?.kind === "tokens") continue;
    const next = after[key];
    const previous = before[key];
    const current = map.get(key);
    if (shape?.kind === "entries" && !map.has(key) && (next === undefined || keyable(next)) &&
        (previous === undefined || keyable(previous))) {
      applyList(map, previous ?? [], next ?? [], { kind: "list", element: shape.element ?? ENTITY }, undefined, entryPrefix(key));
    } else if (next === undefined) {
      map.delete(key);
    } else if (shape?.kind === "text" && typeof next === "string" && typeof previous === "string" &&
        current instanceof Y.Text) {
      spliceText(current, previous, next, exact?.target === current ? exact : undefined);
    } else if (shape?.kind === "list" && keyable(next) && keyable(previous) && current instanceof Y.Map) {
      applyList(current as YMap, previous, next, shape, exact);
    } else if (shape?.kind === "map" && isObject(next) && isObject(previous) && current instanceof Y.Map) {
      applyFields(current as YMap, previous, next, shape.fields, exact);
    } else {
      writeValue(map, key, next, shape);
    }
  }
  if (touched && fields.tokens && Object.hasOwn(after, "tokens")) {
    // Changing the text without touching the tokens is not token authorship:
    // the stale tokens are dropped and recomputed from the new text.
    if (sameJson(before.text, after.text) || !sameJson(before.tokens, after.tokens)) adoptTokens(map, after);
    else if (map.has(TOKEN_PIN)) map.delete(TOKEN_PIN);
  }
}

function applyList(listMap: YMap, before: JsonObject[], after: JsonObject[], shape: Extract<Shape, { kind: "list" }>,
  exact?: ExactDraftTextEdit, prefix = ""): void {
  const beforeById = new Map(before.map((item) => [item.id as string, item]));
  const afterIds = new Set(after.map((item) => item.id as string));
  // Keep bundle metadata available when a concurrent update sends a row back
  // to a bundle that another update just emptied. Empty bundles are not shown.
  if (!shape.retainRemoved) {
    const removed = [...beforeById.keys()].filter(id => !afterIds.has(id));
    if (shape.element === ROW && listMap.doc) guardRemoval(listMap.doc, removed);
    for (const id of removed) listMap.delete(prefix + id);
  }

  const beforeOrder = before.map((item) => item.id as string).filter((id) => afterIds.has(id));
  const afterOrder = after.map((item) => item.id as string).filter((id) => beforeById.has(id));
  const reordered = beforeOrder.some((id, index) => id !== afterOrder[index]);

  // Where each target element sits today; new or re-created elements have no position.
  const positions = after.map((item) => {
    const id = item.id as string;
    return beforeById.has(id) ? positionOf(listMap.get(prefix + id)) : undefined;
  });
  // Without a reorder, existing elements keep their place; only new ones are slotted in.
  const keep = reordered ? longestIncreasing(positions) : new Set(positions.map((_, index) => index));
  let low = "";
  after.forEach((item, index) => {
    const id = item.id as string;
    const previous = beforeById.get(id);
    const existing = listMap.get(prefix + id);
    const held = positions[index];
    let position: string;
    if (held !== undefined && keep.has(index) && held > low) {
      position = held;
    } else {
      let high: string | null = null;
      for (let later = index + 1; later < after.length && high === null; later += 1) {
        const candidate = positions[later];
        if (candidate !== undefined && keep.has(later) && candidate > low) high = candidate;
      }
      position = positionBetween(low, high);
    }
    low = position;
    if (previous && existing instanceof Y.Map) {
      if (position !== held) (existing as YMap).set(POSITION, position);
      applyFields(existing as YMap, previous, item, shape.element, exact);
    } else if (!previous || !sameJson(previous, item)) {
      // Unknown here, or removed live while the writer changed it: (re)create as written.
      writeElement(listMap, item, position, shape.element, prefix);
    }
  });
}

/** Indexes of a longest strictly increasing run of the defined positions. */
function longestIncreasing(positions: (string | undefined)[]): Set<number> {
  const tails: number[] = [];
  const previous = new Array<number>(positions.length).fill(-1);
  positions.forEach((position, index) => {
    if (position === undefined) return;
    let lowIndex = 0;
    let highIndex = tails.length;
    while (lowIndex < highIndex) {
      const middle = (lowIndex + highIndex) >> 1;
      if (positions[tails[middle]!]! < position) lowIndex = middle + 1;
      else highIndex = middle;
    }
    if (lowIndex > 0) previous[index] = tails[lowIndex - 1]!;
    tails[lowIndex] = index;
  });
  const keep = new Set<number>();
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]!) keep.add(index);
  return keep;
}

/**
 * Apply the difference between two JSON snapshots to the shared document.
 * Only what changed between `before` and `after` is touched, so anything other
 * people changed in the meantime is kept. Call inside a transaction.
 */
export function applyRootChange(doc: Y.Doc, before: JsonObject, after: JsonObject, draftEdit?: DraftTextEdit): void {
  upgradeRows(doc);
  const split = !draftEdit ? recordSplit(doc, before.document, after.document) : undefined;
  const target = draftEdit && findDraftRowText(doc, draftEdit.rowId);
  const join = !draftEdit ? planJoinCopy(doc, before.document, after.document) : undefined;
  applyFields(doc.getMap(ROOT_KEY), storeRows(before), storeRows(after), ROOT_SHAPE,
    draftEdit && target ? { ...draftEdit, target } : split ?? join?.edit);
  if (join) recordJoinCopy(doc, join);
}

/** The part of a Yjs DeleteSet this module reads. */
export interface RestoredItems { clients: Map<number, Array<{ clock: number; len: number }>> }

/**
 * Undo and Redo bring deleted characters back as new Yjs items, so a restored
 * word would otherwise get a new token ID. Record, for each restored run of
 * characters, which original characters it stands for; a word starting on a
 * restored character then reads the ID its original had, whether or not that
 * character was a word start when it was deleted. One short entry per run
 * (not per word), so a large Redo stays small. Saved Stash and history
 * entries, and anchors on the word, still match after the same person undoes
 * and redoes. `restored` is the DeleteSet of the stack item that was just popped.
 */
export function carryRestoredTokenIds(doc: Y.Doc, restored: RestoredItems, origin: unknown): void {
  const byText = new Map<Y.Text, Array<{ client: number; clock: number; from: string }>>();
  for (const [client, ranges] of restored.clients) {
    for (const { clock, len } of ranges) {
      for (let at = clock; at < clock + len; at += 1) {
        // The same walk Yjs uses to follow a redone item to its replacement.
        let next: Y.ID | null = Y.createID(client, at);
        let item: Y.Item | Y.AbstractStruct;
        let diff = 0;
        do {
          if (diff > 0) next = Y.createID(next.client, next.clock + diff);
          item = Y.getItem(doc.store, next);
          diff = next.clock - item.id.clock;
          next = item instanceof Y.Item ? item.redone : null;
        } while (next !== null);
        const id = Y.createID(item.id.client, item.id.clock + diff);
        if (!(item instanceof Y.Item) || item.deleted || !(item.parent instanceof Y.Text)) continue;
        const list = byText.get(item.parent) ?? [];
        list.push({ client: id.client, clock: id.clock, from: `${client}:${at}` });
        byText.set(item.parent, list);
      }
    }
  }
  if (!byText.size) return;
  doc.transact(() => {
    for (const [text, characters] of byText) {
      const row = text._item?.parent;
      if (!(row instanceof Y.Map)) continue;
      const seeds: unknown = (row as YMap).get(TOKEN_SEEDS);
      if (!(seeds instanceof Y.Map)) continue;
      const index = aliasIndex(seeds);
      let run: { client: number; clock: number; from: [number, number]; length: number } | undefined;
      const flush = () => {
        if (run) (seeds as YMap).set(`${ALIAS}${run.client}:${run.clock}`, `${run.from[0]}:${run.from[1]}:${run.length}`);
        run = undefined;
      };
      for (const character of characters) {
        const [fromClient, fromClock] = originalKey(index, character.from).split(":").map(Number) as [number, number];
        if (fromClient === character.client && fromClock === character.clock) { flush(); continue; }
        if (run && run.client === character.client && run.clock + run.length === character.clock &&
            run.from[0] === fromClient && run.from[1] + run.length === fromClock) run.length += 1;
        else {
          flush();
          run = { client: character.client, clock: character.clock, from: [fromClient, fromClock], length: 1 };
        }
      }
      flush();
    }
  }, origin);
}
