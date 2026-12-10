// The review snapshots need only the fields read by review_target_rules.py.
interface Block {
  readonly id: string;
  readonly type: string;
  readonly text?: string | null;
}

interface DocumentSnapshot {
  readonly activeDraft: { readonly blocks: readonly Block[] };
}

interface FrameRange {
  readonly startFrame: number;
  readonly endFrame: number;
}

interface ReviewEvent {
  readonly eventId: string;
  readonly kind: string;
  readonly trackId: string;
  readonly recordRange: FrameRange;
  readonly sourceRange: FrameRange | null;
  readonly provenance: { readonly blockId: string; readonly deliveredSourceHash?: string | null };
  readonly pictureTreatment?: unknown;
}

interface ManifestSnapshot {
  readonly events: readonly ReviewEvent[];
}

export interface OutboundReviewInput {
  readonly baselineDocument: DocumentSnapshot;
  readonly currentDocument: DocumentSnapshot;
  readonly baselineManifest: ManifestSnapshot;
  readonly currentManifest: ManifestSnapshot;
}

export interface OutboundReviewCard {
  rows: string[];
  kinds: string[];
  disposition: "selected";
}

export interface OutboundReviewResult {
  cards: OutboundReviewCard[];
  counts: { selected: number; skipped: number; blocked: number };
}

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

function eventsByRow(manifest: ManifestSnapshot): Map<string, ReviewEvent[]> {
  const result = new Map<string, ReviewEvent[]>();
  for (const event of manifest.events) {
    if (event.kind === "music") continue;
    const row = event.provenance.blockId;
    const bucket = result.get(row);
    if (bucket) bucket.push(event);
    else result.set(row, [event]);
  }
  return result;
}

// T1/T7: compare events by identity and by shape relative to the earliest
// event of their own row, not by absolute record position or manifest order.
// Section markers have null source ranges and are not passed to this helper.
function rowShape(events: readonly ReviewEvent[]): Map<string, string> {
  if (events.length === 0) return new Map();
  const start = Math.min(...events.map((event) => event.recordRange.startFrame));
  return new Map(events.map((event) => {
    const source = event.sourceRange;
    if (source === null) throw new Error("Row clip has no source range");
    return [event.eventId, JSON.stringify([
      event.kind, event.trackId, event.recordRange.startFrame - start,
      event.recordRange.endFrame - event.recordRange.startFrame,
      source.startFrame, source.endFrame, event.provenance.deliveredSourceHash,
      event.pictureTreatment ?? null,
    ])];
  }));
}

function shapeChanged(before: readonly ReviewEvent[], after: readonly ReviewEvent[]): boolean {
  const oldShape = rowShape(before);
  const newShape = rowShape(after);
  return oldShape.size !== newShape.size ||
    [...oldShape].some(([id, shape]) => newShape.get(id) !== shape);
}

function card(rows: string[], kind: string): OutboundReviewCard {
  return { rows, kinds: [kind], disposition: "selected" };
}

export function buildOutboundReviewCards(input: OutboundReviewInput): OutboundReviewResult {
  const { baselineDocument, currentDocument, baselineManifest, currentManifest } = input;
  const before = rowIds(baselineDocument);
  const after = rowIds(currentDocument);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const added = new Set(after.filter((row) => !beforeSet.has(row)));
  const removed = new Set(before.filter((row) => !afterSet.has(row)));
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
    }
  }

  const cards = [
    ...runs(added, after).map((rows) => card(rows, "rows-added")),
    ...runs(removed, before).map((rows) => card(rows, "rows-removed")),
    ...runs(moved, after).map((rows) => card(rows, "rows-moved")),
    // Moved rows already have their structural card, even if also edited.
    ...changed.filter((row) => !moved.has(row)).map((row) => card([row], "row-edited")),
  ];
  return { cards, counts: { selected: cards.length, skipped: 0, blocked: 0 } };
}
