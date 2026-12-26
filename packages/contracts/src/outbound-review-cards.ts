import { isDeepStrictEqual } from "node:util";

import { transitionChanges, type TransitionPlanSnapshot } from "./outbound-review-transitions.js";

// The review snapshots need only the fields read by review_target_rules.py.
interface Block {
  readonly id: string;
  readonly type: string;
  readonly text?: string | null;
  readonly title?: string;
}

interface DocumentSnapshot {
  readonly id?: string;
  readonly projectId?: string;
  readonly rowAudioSpans?: readonly { readonly startRowId: string }[];
  readonly rowTransitions?: readonly { readonly fromRowId?: string; readonly toRowId: string }[];
  readonly activeDraft: { readonly blocks: readonly Block[] };
}

interface FrameRange {
  readonly startFrame: number;
  readonly endFrame: number;
}

export interface ReviewEvent {
  readonly eventId: string;
  readonly kind: string;
  readonly trackId: string;
  readonly recordRange: FrameRange;
  readonly sourceRange: FrameRange | null;
  readonly provenance: { readonly blockId: string; readonly sourceId?: string | null; readonly originalSourceHash?: string | null; readonly deliveredSourceHash?: string | null };
  readonly pictureTreatment?: unknown;
  readonly youtubePageComposite?: unknown;
  readonly pageSpotlight?: unknown;
  readonly trackRole?: string;
  readonly resolveClip?: unknown;
  readonly music?: {
    readonly startRowId: string;
    readonly endRowId: string;
    readonly gainDb: number;
    readonly requestedEndFrame: number;
  };
}

export interface ManifestSnapshot {
  readonly events: readonly ReviewEvent[];
  readonly transitions?: readonly TransitionPlanSnapshot[];
}

export interface OutboundReviewInput {
  readonly baselineDocument: DocumentSnapshot;
  readonly currentDocument: DocumentSnapshot;
  readonly baselineManifest: ManifestSnapshot;
  readonly currentManifest: ManifestSnapshot;
  /** Resolve edits answered "Keep current script" in the last inbound review. */
  readonly resolveCorrections?: readonly ResolveCorrection[];
  /** Rows and dividers beside a transition only Resolve has, and why their change waits. */
  readonly cannotUpdateRows?: Readonly<Record<string, string>>;
}

export interface ResolveCorrection {
  readonly rows: readonly string[];
  readonly resolveItemIds: readonly string[];
  /** For clips in a gap, which have no script row: the row they follow. */
  readonly afterRowId: string | null;
  readonly cannotUpdate: string | null;
}

interface VersionNotice {
  newerRows?: string[];
  badge?: "Newer script version available";
  action?: "Update row";
}

export interface OutboundReviewCard extends VersionNotice {
  rows: string[];
  kinds: string[];
  disposition: "selected";
  /** Why VERA can't carry this change out yet, whatever Resolve holds. */
  cannotUpdate?: string;
}

export interface OutboundReviewResult {
  cards: OutboundReviewCard[];
  counts: { selected: number; skipped: number; blocked: number };
}

const neighborUnproved = "Changing a row next to a transition is not proved yet.";

function rowIds(document: DocumentSnapshot): string[] {
  return document.activeDraft.blocks.filter((block) => block.type !== "section").map((block) => block.id);
}

// T4: longest increasing subsequence of baseline indices, then prefer keeping
// rows that went earlier (or stayed). Exact score ties keep the first choice,
// including the final endpoint, just like the Python prototype.
function movedRows(before: readonly string[], after: readonly string[]): Set<string> {
  const oldIndex = new Map(before.map((row, index) => [row, index]));
  const common = after.filter((row) => oldIndex.has(row));
  const indices = common.map((row) => oldIndex.get(row)!);
  interface Choice { length: number; kept: number; previous: number }
  const best: Choice[] = [];
  const better = (a: Choice, b: Choice) =>
    a.length > b.length || (a.length === b.length && a.kept > b.kept);
  let end = -1;
  for (const [i, index] of indices.entries()) {
    const keep = i <= index ? 1 : 0;
    let choice: Choice = { length: 1, kept: keep, previous: -1 };
    for (let j = 0; j < i; j++) {
      if (indices[j]! >= index) continue;
      const previous = best[j]!;
      const candidate = { length: previous.length + 1, kept: previous.kept + keep, previous: j };
      if (better(candidate, choice)) choice = candidate;
    }
    best.push(choice);
    if (end === -1 || better(choice, best[end]!)) end = i;
  }
  const moved = new Set(common);
  while (end !== -1) {
    moved.delete(common[end]!);
    end = best[end]!.previous;
  }
  return moved;
}

function runs(wanted: ReadonlySet<string>, order: readonly string[]): string[][] {
  const result: string[][] = [];
  let run: string[] | undefined;
  for (const row of order) {
    if (!wanted.has(row)) {
      run = undefined;
      continue;
    }
    if (!run) {
      run = [];
      result.push(run);
    }
    run.push(row);
  }
  return result;
}

/** A placed sound (A5-A8) can span rows and never sets a row's own shape. */
export function isBed(event: Pick<ReviewEvent, "kind" | "trackRole">): boolean {
  return event.kind === "music" || event.kind === "row_audio" || (event.kind === "resolve_clip" && event.trackRole === "music");
}

function eventsByRow(manifest: ManifestSnapshot): Map<string, ReviewEvent[]> {
  const result = new Map<string, ReviewEvent[]>();
  for (const event of manifest.events) {
    if (isBed(event) || event.kind === "script_marker") continue;
    const row = event.provenance.blockId;
    const bucket = result.get(row);
    if (bucket) bucket.push(event);
    else result.set(row, [event]);
  }
  return result;
}

// T1/T7: compare events by identity and by shape relative to the earliest
// event of their own row, not by absolute record position or manifest order.
// Narration, placeholders and native cuts can have no source range.
function rowShape(events: readonly ReviewEvent[]): Map<string, string> {
  if (events.length === 0) return new Map();
  const start = Math.min(...events.map((event) => event.recordRange.startFrame));
  return new Map(events.map((event) => {
    const source = event.sourceRange;
    return [event.eventId, JSON.stringify([
      event.kind, event.trackId, event.recordRange.startFrame - start,
      event.recordRange.endFrame - event.recordRange.startFrame,
      source?.startFrame, source?.endFrame, event.provenance.deliveredSourceHash, event.resolveClip,
      event.pictureTreatment ?? null, event.youtubePageComposite ?? null, event.pageSpotlight ?? null,
    ])];
  }));
}

function shapeChanged(before: readonly ReviewEvent[], after: readonly ReviewEvent[]): boolean {
  const oldShape = rowShape(before);
  const newShape = rowShape(after);
  return oldShape.size !== newShape.size ||
    [...oldShape].some(([id, shape]) => newShape.get(id) !== shape);
}

// T13: the media a row's own clips show. A prepared file is cut per use, so
// compare the original, never the delivered file.
function sources(events: readonly ReviewEvent[]): Set<string> {
  const found = events.filter((event) => event.kind !== "narration").map(({ provenance, resolveClip }) =>
    provenance.originalSourceHash || provenance.sourceId || (resolveClip as { mediaId?: string } | null | undefined)?.mediaId);
  return new Set(found.filter((source): source is string => Boolean(source)));
}

/** T13: two rows that each took a clip the other gave up are one change (C13). */
function clipTrades(rows: readonly string[], before: Map<string, ReviewEvent[]>, after: Map<string, ReviewEvent[]>): string[][] {
  const moves = rows.map((row) => {
    const old = sources(before.get(row) ?? []), now = sources(after.get(row) ?? []);
    return { row, lost: [...old].filter((item) => !now.has(item)), gained: new Set([...now].filter((item) => !old.has(item))) };
  });
  return moves.flatMap((a, index) => moves.slice(index + 1).flatMap((b) =>
    a.lost.some((item) => b.gained.has(item)) && b.lost.some((item) => a.gained.has(item)) ? [[a.row, b.row]] : []));
}

/** The words alone, so a changed capital or full stop doesn't hide a move. */
function plainWords(text: string | null | undefined): string[] {
  return (text ?? "").toLowerCase().split(/\s+/u)
    .map((word) => word.replace(/^[.,;:!?"'()“”‘’…–—-]+|[.,;:!?"'()“”‘’…–—-]+$/gu, "")).filter(Boolean);
}

/**
 * The words that left their place and the words put in, reading both in order. A word that stays
 * put is neither, even if another like it arrives. _lost_and_gained in review_target_rules.py walks
 * the same way, so both make the same choice on a tie.
 */
function lostAndGained(old: readonly string[], now: readonly string[]): { lost: Set<string>; gained: Set<string> } {
  const kept = Array.from({ length: old.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) {
      kept[i]![j] = old[i] === now[j] ? kept[i + 1]![j + 1]! + 1 : Math.max(kept[i + 1]![j]!, kept[i]![j + 1]!);
    }
  }
  const lost = new Set<string>(), gained = new Set<string>();
  let i = 0, j = 0;
  while (i < old.length && j < now.length) {
    if (old[i] === now[j]) { i++; j++; }
    else if (kept[i + 1]![j]! >= kept[i]![j + 1]!) lost.add(old[i++]!);
    else gained.add(now[j++]!);
  }
  for (const word of old.slice(i)) lost.add(word);
  for (const word of now.slice(j)) gained.add(word);
  return { lost, gained };
}

/**
 * Rows one script edit moved words between: a join or a split, whole or part.
 * Rows beside each other are linked by any word that left one and was put in the other, even if
 * another like it took its place.
 * Single words turn up anywhere, so rows further apart need three in a row.
 */
function sharedWords(before: readonly string[], after: readonly string[],
  old: ReadonlyMap<string, string | null>, current: ReadonlyMap<string, string | null>): [string, string][] {
  const was = new Set(before), is = new Set(after);
  const beside = new Set<string>();
  for (const [order, other] of [[before, is], [after, was]] as const) {
    for (const row of order) {
      const kept = order.filter((id) => id === row || other.has(id)), at = kept.indexOf(row);
      for (const id of [kept[at - 1], kept[at + 1]]) if (id !== undefined) beside.add(JSON.stringify([row, id])).add(JSON.stringify([id, row]));
    }
  }
  const runs = (words: readonly string[]) => new Set(words.slice(2).map((_, index) => words.slice(index, index + 3).join(" ")));
  const minus = (one: ReadonlySet<string>, two: ReadonlySet<string>) => new Set([...one].filter((item) => !two.has(item)));
  const meet = (one: ReadonlySet<string>, two: ReadonlySet<string>) => [...one].some((item) => two.has(item));
  const changed = [...new Set([...before, ...after])].flatMap((row) => {
    const from = plainWords(was.has(row) ? old.get(row) : null), to = plainWords(is.has(row) ? current.get(row) : null);
    return from.join(" ") === to.join(" ") ? [] : [{
      row, ...lostAndGained(from, to),
      lostRuns: minus(runs(from), runs(to)), gainedRuns: minus(runs(to), runs(from)),
    }];
  });
  return changed.flatMap((a) => changed.filter((b) => a !== b && (meet(a.lostRuns, b.gainedRuns) ||
    (beside.has(JSON.stringify([a.row, b.row])) && meet(a.lost, b.gained)))).map((b): [string, string] => [a.row, b.row]));
}

function card(rows: string[], kind: string): OutboundReviewCard {
  return { rows, kinds: [kind], disposition: "selected" };
}

// T6: compare the bed's local offset and length rule, not its absolute
// position. A filled bed follows its requested end through a ripple.
function musicShapes(manifest: ManifestSnapshot, rows: Map<string, ReviewEvent[]>) {
  const starts = new Map([...rows].map(([row, events]) =>
    [row, Math.min(...events.map((event) => event.recordRange.startFrame))]));
  const result = new Map<string, { owner: string; shape: string }>();
  for (const event of manifest.events) {
    if (!isBed(event)) continue;
    if (event.kind === "resolve_clip") {
      // Native beds already store their offset relative to the owning row.
      const owner = event.provenance.blockId;
      result.set(event.eventId, { owner, shape: JSON.stringify([owner, event.resolveClip]) });
      continue;
    }
    const music = event.music;
    if (!music) throw new Error("Music event has no bed metadata");
    const { startFrame, endFrame } = event.recordRange;
    result.set(event.eventId, {
      owner: music.startRowId,
      shape: JSON.stringify([
        music.startRowId, music.endRowId, music.gainDb,
        startFrame - (starts.get(music.startRowId) ?? startFrame),
        endFrame === music.requestedEndFrame ? "fill" : endFrame - startFrame,
        event.provenance.deliveredSourceHash,
      ]),
    });
  }
  return result;
}

// T8: heading identity is its title and next narration row, not frame.
function headingShapes(document: DocumentSnapshot): Map<string, string> {
  const result = new Map<string, string>();
  let following: string | null = null;
  for (const block of [...document.activeDraft.blocks].reverse()) {
    if (block.type === "section") result.set(block.id, JSON.stringify([block.title ?? "", following]));
    else following = block.id;
  }
  return result;
}

// T13: changes that touch the same row are one card. A trade can join two groups.
function mergeCards(raw: OutboundReviewCard[]): OutboundReviewCard[] {
  const merged: OutboundReviewCard[] = [];
  for (const next of raw) {
    const [first, ...others] = merged.filter((existing) => existing.rows.some((row) => next.rows.includes(row)));
    if (!first) {
      merged.push(next);
      continue;
    }
    for (const other of [...others, next]) {
      first.rows.push(...other.rows.filter((row) => !first.rows.includes(row)));
      first.kinds = [...new Set([...first.kinds, ...other.kinds])].sort();
      // As in Python, a queued correction's own reason comes last and wins.
      const reason = other.cannotUpdate ?? first.cannotUpdate;
      if (reason) first.cannotUpdate = reason;
    }
    for (const absorbed of others) merged.splice(merged.indexOf(absorbed), 1);
  }
  return merged;
}

// Current document order, with removed blocks inserted before their next
// surviving baseline neighbour (or at the end). Only presentation changes;
// the prototype's grouping and within-card order remain intact.
function presentationOrder(baseline: DocumentSnapshot, current: DocumentSnapshot): Map<string, number> {
  const order = current.activeDraft.blocks.map((block) => block.id);
  const present = new Set(order);
  let pending: string[] = [];
  for (const { id } of baseline.activeDraft.blocks) {
    if (!present.has(id)) {
      pending.push(id);
    } else if (pending.length) {
      order.splice(order.indexOf(id), 0, ...pending);
      pending = [];
    }
  }
  order.push(...pending);
  return new Map(order.map((id, index) => [id, index]));
}

// T22 is relative to the opened script. Do not replace that snapshot or
// recompute the user's selection just because more edits have arrived.
function newerRows(opened: DocumentSnapshot, latest: DocumentSnapshot): Set<string> {
  if (opened.id !== latest.id || opened.projectId !== latest.projectId) {
    throw new Error("Newer script belongs to another project or document");
  }
  function contents(doc: DocumentSnapshot) {
    const rows = new Map(doc.activeDraft.blocks.map(block => [block.id, { block, spans: [] as unknown[] }]));
    for (const span of doc.rowAudioSpans ?? []) rows.get(span.startRowId)?.spans.push(span);
    return rows;
  }
  const before = contents(opened);
  const after = contents(latest);
  const changed = movedRows([...before.keys()], [...after.keys()]);
  for (const row of new Set([...before.keys(), ...after.keys()])) {
    if (!isDeepStrictEqual(before.get(row), after.get(row))) changed.add(row);
  }
  const transitions = (doc: DocumentSnapshot) => new Map((doc.rowTransitions ?? [])
    .map((pair) => [`${pair.fromRowId ?? ""}|${pair.toRowId}`, pair]));
  const oldPairs = transitions(opened), newPairs = transitions(latest);
  for (const key of new Set([...oldPairs.keys(), ...newPairs.keys()])) {
    if (!isDeepStrictEqual(oldPairs.get(key), newPairs.get(key))) changed.add(key);
  }
  return changed;
}

/** Refresh existing S05 cards without rebuilding their IDs, dispositions or frozen plan. */
export function flagNewerScriptRows<T extends { readonly rows: readonly string[] }>(
  cards: readonly T[], opened: DocumentSnapshot, latest: DocumentSnapshot,
): (T & VersionNotice)[] {
  const changed = newerRows(opened, latest);
  return cards.map(card => {
    const entry: T & VersionNotice = { ...card };
    const affected = card.rows.filter(row => changed.has(row));
    if (affected.length) {
      entry.newerRows = affected;
      entry.badge = "Newer script version available";
      entry.action = "Update row";
    } else {
      delete entry.newerRows;
      delete entry.badge;
      delete entry.action;
    }
    return entry;
  });
}

/** What outbound-review.ts needs to keep the parts of one script edit together. */
export interface OutboundEdits {
  /** Rows a join or split changed together. A row merged away has no card of its own. */
  readonly together: readonly (readonly [string, string])[];
  /** Rows the script added or moved. */
  readonly placed: ReadonlySet<string>;
  /** Rows that wait whatever Resolve holds, and why. */
  readonly refused: ReadonlyMap<string, string>;
}

export function buildOutboundReviewCards(input: OutboundReviewInput, latest?: DocumentSnapshot): OutboundReviewResult {
  const { cards, counts } = outboundCardsAndEdits(input, latest);
  return { cards, counts };
}

export function outboundCardsAndEdits(input: OutboundReviewInput, latest?: DocumentSnapshot): OutboundReviewResult & { edits: OutboundEdits } {
  const { baselineDocument, currentDocument, baselineManifest, currentManifest } = input;
  const before = rowIds(baselineDocument);
  const after = rowIds(currentDocument);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const added = new Set(after.filter((row) => !beforeSet.has(row)));
  const removed = new Set(before.filter((row) => !afterSet.has(row)));
  const merged = new Map<string, string>();
  const moved = movedRows(before, after);
  const beforeText = new Map(baselineDocument.activeDraft.blocks.map((block) => [block.id, block.text ?? null]));
  const afterText = new Map(currentDocument.activeDraft.blocks.map((block) => [block.id, block.text ?? null]));
  const beforeEvents = eventsByRow(baselineManifest);
  const afterEvents = eventsByRow(currentManifest);
  const changed = before.filter((row) => afterSet.has(row) &&
    (beforeText.get(row) !== afterText.get(row) ||
      shapeChanged(beforeEvents.get(row) ?? [], afterEvents.get(row) ?? [])));

  // T5: the removed words must now appear in the immediately preceding
  // baseline row. Do not infer merges from similar text elsewhere.
  for (const [index, row] of before.entries()) {
    if (!removed.has(row)) continue;
    const words = beforeText.get(row);
    const neighbour = before[index - 1];
    if (words && neighbour !== undefined && (afterText.get(neighbour) ?? "").includes(words)) {
      removed.delete(row);
      merged.set(row, neighbour);
    }
  }

  const oldMusic = musicShapes(baselineManifest, beforeEvents);
  const newMusic = musicShapes(currentManifest, afterEvents);
  const owners = new Set<string>();
  for (const id of new Set([...oldMusic.keys(), ...newMusic.keys()])) {
    const previous = oldMusic.get(id);
    const next = newMusic.get(id);
    if (previous?.shape === next?.shape) continue;
    const owner = (previous ?? next)!.owner;
    // Existing beds belong to their baseline owner; newly added beds may
    // start on a newly added row. Reject owners absent from both documents.
    if (!beforeSet.has(owner) && !afterSet.has(owner)) {
      throw new Error("Music review owner is absent from both snapshots: " + owner);
    }
    owners.add(owner);
  }

  let cards = mergeCards([
    ...runs(added, after).map((rows) => card(rows, "rows-added")),
    ...runs(removed, before).map((rows) => card(rows, "rows-removed")),
    ...runs(moved, after).map((rows) => card(rows, "rows-moved")),
    ...clipTrades(changed, beforeEvents, afterEvents).map((rows) => card(rows, "clips-traded")),
    // Moved rows already have their structural card, even if also edited.
    ...changed.filter((row) => !moved.has(row)).map((row) => card([row], "row-edited")),
    ...[...before, ...after.filter((row) => !beforeSet.has(row))]
      .filter((row) => owners.has(row)).map((row) => card([row], "music")),
  ]);
  const oldHeadings = headingShapes(baselineDocument);
  const newHeadings = headingShapes(currentDocument);
  for (const id of [...new Set([...oldHeadings.keys(), ...newHeadings.keys()])].sort()) {
    if (oldHeadings.get(id) !== newHeadings.get(id)) cards.push(card([id], "marker"));
  }
  const placed = new Set([...added, ...moved]);
  const transitions = transitionChanges(baselineManifest, currentManifest, after, placed);
  for (const { boundary, kind, reason } of transitions.changes) {
    cards.push({ ...card([boundary], kind), ...(reason ? { cannotUpdate: reason } : {}) });
  }
  // Kept over Resolve's edit: the row goes back to the script on Update.
  const corrections = input.resolveCorrections ?? [];
  cards = mergeCards([...cards, ...corrections.map(({ rows, cannotUpdate }) =>
    ({ ...card([...rows], "resolve-correction"), ...(cannotUpdate ? { cannotUpdate } : {}) }))]);
  const refused = new Map([
    ...[...transitions.unprovedRows].map((row) => [row, neighborUnproved] as const),
    ...Object.entries(input.cannotUpdateRows ?? {}),
  ]);
  for (const entry of cards) {
    const row = entry.rows.find((id) => refused.has(id));
    if (row !== undefined && entry.kinds.some((kind) => kind !== "marker" && kind !== "music")) {
      entry.cannotUpdate ??= refused.get(row)!;
    }
  }
  const order = presentationOrder(baselineDocument, currentDocument);
  for (const { rows, afterRowId } of corrections) {
    for (const row of rows) {
      if (!row.includes("|") && !order.has(row)) order.set(row, afterRowId === null ? -0.5 : order.get(afterRowId)! + 0.25);
    }
  }
  // A transition sits on the divider just before its second row.
  const place = (row: string) => row.includes("|") ? order.get(row.slice(row.indexOf("|") + 1))! - 0.5 : order.get(row)!;
  const rank = (entry: OutboundReviewCard) => Math.min(...entry.rows.map(place));
  cards.sort((a, b) => rank(a) - rank(b));
  return {
    cards: latest ? flagNewerScriptRows(cards, currentDocument, latest) : cards,
    counts: { selected: cards.length, skipped: 0, blocked: 0 },
    edits: { together: [...sharedWords(before, after, beforeText, afterText), ...merged], placed, refused },
  };
}
