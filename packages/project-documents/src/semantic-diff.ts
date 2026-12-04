import type { ScriptDocumentV2 } from "@vera/contracts/v2";

import { fingerprint, ProjectDocumentInputError } from "./model.js";

/** Semantic document facts, not a CRDT operation log or an arbitrary JSON patch. */
export type SemanticSurface = "document" | "draft_block" | "supporting_item";
export type SemanticKind = "added" | "removed" | "modified" | "reordered";
export interface SemanticChange {
  readonly surface: SemanticSurface;
  readonly entityId: string;
  readonly kind: SemanticKind;
  readonly fields: readonly string[];
}

const byCodeUnit = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const equal = (a: unknown, b: unknown): boolean =>
  fingerprint({ value: a }) === fingerprint({ value: b });

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort(byCodeUnit).filter((field) => !equal(before[field], after[field]));
}

function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  const indexed = new Map<string, T>();
  for (const item of items) {
    if (indexed.has(item.id)) throw new ProjectDocumentInputError("Duplicate semantic identity.");
    indexed.set(item.id, item);
  }
  return indexed;
}

/** Mark both endpoints of each relative-order inversion, not shifted absolute indices.
 * Snapshots cannot tell which of two inverted blocks the editor actually moved.
 */
function relativeOrderChanges<T extends { id: string }>(
  before: readonly T[], after: readonly T[],
): Set<string> {
  const positions = new Map(before.map((item, index) => [item.id, index]));
  const retained = after.flatMap(({ id }) => {
    const index = positions.get(id);
    return index === undefined ? [] : [{ id, index }];
  });
  const reordered = new Set<string>();
  let highest = -1;
  for (const { id, index } of retained) {
    if (index < highest) reordered.add(id);
    highest = Math.max(highest, index);
  }
  let lowest = before.length;
  for (let i = retained.length - 1; i >= 0; i--) {
    const { id, index } = retained[i]!;
    if (index > lowest) reordered.add(id);
    lowest = Math.min(lowest, index);
  }
  return reordered;
}

/** A longest increasing subsequence keeps the maximum number of retained items
 * in place. For equal-length candidates, keep the tail with the lower old index.
 */
function minimumOrderChanges(before: readonly LocatedEntity[], after: readonly LocatedEntity[]): Set<string> {
  const positions = new Map(before.map(({ id }, index) => [id, index]));
  interface Tail {
    id: string;
    position: number;
    previous: Tail | undefined;
  }
  const tails: Tail[] = [];
  const moved = new Set<string>();
  for (const { id } of after) {
    const position = positions.get(id);
    if (position === undefined) continue;
    moved.add(id);
    let start = 0;
    let end = tails.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (tails[middle]!.position < position) start = middle + 1;
      else end = middle;
    }
    tails[start] = { id, position, previous: tails[start - 1] };
  }
  for (let item = tails.at(-1); item; item = item.previous) moved.delete(item.id);
  return moved;
}

function compareEntities<T extends { id: string }>(
  surface: "draft_block" | "supporting_item", before: readonly T[], after: readonly T[],
): SemanticChange[] {
  const left = byId(before);
  const right = byId(after);
  const reordered = surface === "draft_block" ? relativeOrderChanges(before, after) : new Set<string>();
  const result: SemanticChange[] = [];
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort(byCodeUnit)) {
    const old = left.get(id);
    const next = right.get(id);
    if (!old) {
      result.push({ surface, entityId: id, kind: "added", fields: [] });
    } else if (!next) {
      result.push({ surface, entityId: id, kind: "removed", fields: [] });
    } else {
      const fields = changedFields(old, next);
      // "order" describes the Draft sequence; "orderKey" remains an actual stored field.
      if (reordered.has(id)) fields.push("order");
      fields.sort(byCodeUnit);
      if (fields.length) result.push({ surface, entityId: id,
        kind: fields.every((field) => field === "orderKey" || field === "order")
          ? "reordered" : "modified", fields });
    }
  }
  return result;
}

function documentFields(document: ScriptDocumentV2) {
  const { title, scriptSettings, stash, stashSections, stashOutline, stashGroups, stashResearchItems,
    rowTransitions, rowAudioSpans, rowReferences } = document;
  return { title, scriptSettings, stash, stashSections, stashOutline, stashGroups, stashResearchItems,
    rowTransitions, rowAudioSpans, rowReferences };
}

function requireSameDocument(before: ScriptDocumentV2, after: ScriptDocumentV2): void {
  if (before.id !== after.id || before.projectId !== after.projectId) {
    throw new ProjectDocumentInputError("Cannot compare different documents.");
  }
}

/** Stable surface-then-ID ordering for the text summary. */
export function compareDocuments(before: ScriptDocumentV2, after: ScriptDocumentV2): SemanticChange[] {
  requireSameDocument(before, after);
  const fields = changedFields(documentFields(before), documentFields(after));
  return [
    ...(fields.length ? [{ surface: "document" as const, entityId: before.id,
      kind: "modified" as const, fields }] : []),
    ...compareEntities("draft_block", before.activeDraft.blocks, after.activeDraft.blocks),
    ...compareEntities("supporting_item",
      before.activeDraft.supportingItems, after.activeDraft.supportingItems),
  ];
}

type StructuredSurface = SemanticSurface | "visual" | "anchor" | "audio_cue";

interface ChangeSide {
  readonly location: {
    readonly parentId: string | null;
    readonly collection: string;
    readonly index: number;
    readonly slotId?: string;
  };
  readonly value: Readonly<Record<string, unknown>>;
}

export interface StructuredChange {
  readonly surface: StructuredSurface;
  readonly entityId: string;
  readonly kind: SemanticKind;
  readonly moved: boolean;
  readonly fields: readonly string[];
  readonly before: ChangeSide | null;
  readonly after: ChangeSide | null;
}

interface LocatedEntity extends ChangeSide {
  readonly id: string;
  readonly surface: StructuredSurface;
  readonly retainedSectionId?: string | null;
}

function snapshotEntities(document: ScriptDocumentV2, retainedSections: ReadonlySet<string>): LocatedEntity[] {
  const result: LocatedEntity[] = [];
  function add(surface: StructuredSurface, id: string, parentId: string | null,
    collection: string, index: number, value: Record<string, unknown>, slotId?: string) {
    result.push({ id, surface, location: { parentId, collection, index, ...(slotId ? { slotId } : {}) }, value });
  }

  const { stash, rowAudioSpans, ...properties } = documentFields(document);
  add("document", document.id, null, "document", 0, properties);
  rowAudioSpans?.forEach((cue, index) => add("audio_cue", cue.id, document.id, "rowAudioSpans", index, { ...cue }));
  function addBlock(block: ScriptDocumentV2["activeDraft"]["blocks"][number],
    parentId: string | null, collection: string, index: number, retainedSectionId?: string | null) {
    const value: Record<string, unknown> = { ...block };
    const rowId = block.id;
    if (block.type === "narration") {
      block.primaryVisualSequence?.slots.forEach((slot, slotIndex) => {
        const id = slot.kind === "content" && slot.payload.kind !== "on_camera" ? slot.payload.payloadId : slot.id;
        add("visual", id, rowId, "primaryVisualSequence", slotIndex, { ...slot }, slot.id);
      });
      block.overlayEvents.forEach((event, eventIndex) =>
        add("visual", event.payload.payloadId, rowId, "overlayEvents", eventIndex, event));
      block.unattachedVisuals?.forEach((visual, visualIndex) =>
        add("visual", visual.payload.payloadId, rowId, "unattachedVisuals", visualIndex, { ...visual }));
      block.annotations?.forEach((annotation, annotationIndex) =>
        add("anchor", annotation.id, rowId, "annotations", annotationIndex, { ...annotation }));
      block.performanceBeats?.forEach((beat, beatIndex) =>
        add("anchor", beat.id, rowId, "performanceBeats", beatIndex, { ...beat }));
      for (const key of ["primaryVisualSequence", "overlayEvents", "unattachedVisuals", "annotations", "performanceBeats"]) {
        delete value[key];
      }
    }
    const attachedFootage = block.type === "narration" ? block.attachedFootage : undefined;
    const visualRow = block.type === "visual_only" ? block : attachedFootage?.clip;
    if (visualRow) {
      const { payload, visualOnlyTiming, additionalVisuals, researchClip, frameBinding, ...clipProperties } = visualRow;
      const collection = block.type === "visual_only" ? "visualOnly" : "attachedFootage";
      [{ payload, visualOnlyTiming, researchClip, frameBinding }, ...(additionalVisuals ?? []) ]
        .forEach((visual, visualIndex) => add("visual", visual.payload.payloadId, rowId, collection, visualIndex, visual));
      if (block.type === "visual_only") {
        for (const key of ["payload", "visualOnlyTiming", "additionalVisuals", "researchClip", "frameBinding"]) {
          delete value[key];
        }
      } else {
        value.attachedFootage = { ...attachedFootage, clip: clipProperties };
      }
    }
    result.push({ id: rowId, surface: "draft_block", location: { parentId, collection, index },
      value, ...(retainedSectionId === undefined ? {} : { retainedSectionId }) });
  }

  let sectionId: string | null = null;
  let retainedSectionId: string | null = null;
  for (const [index, block] of document.activeDraft.blocks.entries()) {
    if (block.type === "section") {
      addBlock(block, null, "sections", index);
      sectionId = block.id;
      if (retainedSections.has(block.id)) retainedSectionId = block.id;
    } else {
      addBlock(block, sectionId, "rows", index, retainedSectionId);
    }
  }
  document.activeDraft.supportingItems.forEach((item, index) =>
    add("supporting_item", item.id, document.id, "supportingItems", index, item));
  for (const bundle of stash ?? []) {
    bundle.rows.forEach((row, index) => addBlock(row, bundle.id, "stash", index));
    bundle.supportingItems.forEach((item, index) =>
      add("supporting_item", item.id, bundle.id, "stash", index, item));
  }
  return result;
}

function collectionKey({ surface, location, retainedSectionId }: LocatedEntity): string {
  // Draft rows are ordered within their retained section; headings are ordered separately.
  const parentId = location.collection === "rows" ? retainedSectionId ?? null : location.parentId;
  return JSON.stringify([surface, parentId, location.collection]);
}

function collections(entities: LocatedEntity[], relocated: ReadonlySet<string>): Map<string, LocatedEntity[]> {
  const groups = new Map<string, LocatedEntity[]>();
  for (const entity of entities) {
    if (relocated.has(entityKey(entity))) continue;
    const key = collectionKey(entity);
    const group = groups.get(key) ?? [];
    group.push(entity);
    groups.set(key, group);
  }
  return groups;
}

function entityKey({ surface, id }: Pick<LocatedEntity, "surface" | "id">): string {
  return JSON.stringify([surface, id]);
}

function changeSide(entity: LocatedEntity): ChangeSide {
  return { location: entity.location, value: entity.value };
}

/** A retained heading moved when the retained rows above it are no longer the same.
 * Inserted and removed headings and rows are context only.
 */
function headingsMovedAcrossRows(before: ScriptDocumentV2, after: ScriptDocumentV2): Set<string> {
  const rowIds = (document: ScriptDocumentV2) =>
    new Set(document.activeDraft.blocks.filter(({ type }) => type !== "section").map(({ id }) => id));
  const oldRows = rowIds(before);
  const newRows = rowIds(after);
  const above = (document: ScriptDocumentV2, retained: ReadonlySet<string>, other: ReadonlySet<string>) => {
    const result = new Map<string, string>();
    const seen: string[] = [];
    for (const { type, id } of document.activeDraft.blocks) {
      if (type === "section") result.set(id, JSON.stringify([...seen].sort(byCodeUnit)));
      else if (retained.has(id) && other.has(id)) seen.push(id);
    }
    return result;
  };
  const oldAbove = above(before, oldRows, newRows);
  const newAbove = above(after, newRows, oldRows);
  return new Set([...oldAbove].filter(([id, rows]) => newAbove.has(id) && newAbove.get(id) !== rows).map(([id]) => id));
}

/** Anchors without their own ID (such as a visual boundary) keep their owning
 * entity's identity and field. A move and an edit can coexist on one entity.
 */
export function compareStructuredDocuments(before: ScriptDocumentV2, after: ScriptDocumentV2): StructuredChange[] {
  requireSameDocument(before, after);
  const oldSections = new Set(before.activeDraft.blocks.filter(({ type }) => type === "section").map(({ id }) => id));
  const retainedSections = new Set(after.activeDraft.blocks
    .filter(({ type, id }) => type === "section" && oldSections.has(id)).map(({ id }) => id));
  const left = snapshotEntities(before, retainedSections);
  const right = snapshotEntities(after, retainedSections);
  const oldById = byId(left.map((item) => ({ id: entityKey(item), item })));
  const newById = byId(right.map((item) => ({ id: entityKey(item), item })));
  const relocated = new Set<string>();
  for (const [key, { item: old }] of oldById) {
    const next = newById.get(key)?.item;
    if (next && (collectionKey(old) !== collectionKey(next) ||
      old.retainedSectionId !== next.retainedSectionId || old.location.slotId !== next.location.slotId)) {
      relocated.add(key);
    }
  }

  const rightGroups = collections(right, relocated);
  const movedKeys = new Set(relocated);
  for (const [key, group] of collections(left, relocated)) {
    for (const id of minimumOrderChanges(group, rightGroups.get(key) ?? [])) {
      movedKeys.add(entityKey({ surface: group[0]!.surface, id }));
    }
  }
  for (const id of headingsMovedAcrossRows(before, after)) movedKeys.add(entityKey({ surface: "draft_block", id }));
  const changes: StructuredChange[] = [];
  for (const key of [...new Set([...oldById.keys(), ...newById.keys()])].sort(byCodeUnit)) {
    const old = oldById.get(key)?.item;
    const next = newById.get(key)?.item;
    const { surface, id: entityId } = (old ?? next)!;
    const fields = old && next ? changedFields(old.value, next.value)
      .filter((field) => field !== "version" && field !== "orderKey") : [];
    const moved = !!(old && next && (movedKeys.has(key) ||
      (surface === "supporting_item" && old.value.orderKey !== next.value.orderKey)));
    if (old && next && !moved && !fields.length) continue;
    changes.push({ surface, entityId, fields, moved,
      kind: !old ? "added" : !next ? "removed" : fields.length ? "modified" : "reordered",
      before: old ? changeSide(old) : null, after: next ? changeSide(next) : null });
  }
  return changes;
}
