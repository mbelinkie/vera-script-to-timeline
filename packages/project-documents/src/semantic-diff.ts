import { presenterWordChoicesV2 } from "@vera/contracts/authoring-v2";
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

/** Stable surface-then-ID ordering, including typed nested visual/anchor field names. */
export function compareDocuments(before: ScriptDocumentV2, after: ScriptDocumentV2): SemanticChange[] {
  if (before.id !== after.id || before.projectId !== after.projectId) {
    throw new ProjectDocumentInputError("Cannot compare different documents.");
  }
  const documentFields = changedFields(
    {
      title: before.title, scriptSettings: before.scriptSettings,
      stash: before.stash, stashSections: before.stashSections,
      stashOutline: before.stashOutline, stashGroups: before.stashGroups, stashResearchItems: before.stashResearchItems,
      rowTransitions: before.rowTransitions, introOutro: before.introOutro, rowAudioSpans: before.rowAudioSpans,
      rowReferences: before.rowReferences,
    },
    {
      title: after.title, scriptSettings: after.scriptSettings,
      stash: after.stash, stashSections: after.stashSections,
      stashOutline: after.stashOutline, stashGroups: after.stashGroups, stashResearchItems: after.stashResearchItems,
      rowTransitions: after.rowTransitions, introOutro: after.introOutro, rowAudioSpans: after.rowAudioSpans,
      rowReferences: after.rowReferences,
    },
  );
  return [
    ...(documentFields.length ? [{ surface: "document" as const, entityId: before.id,
      kind: "modified" as const, fields: documentFields }] : []),
    ...compareEntities("draft_block", before.activeDraft.blocks, after.activeDraft.blocks),
    ...compareEntities("supporting_item",
      before.activeDraft.supportingItems, after.activeDraft.supportingItems),
  ];
}

export type StructuredSurface = "document" | "section" | "row" | "visual" | "overlay" | "supporting_item"
  | "transition" | "audio_cue" | "reference" | "stash_item";
export type StructuredKind = "added" | "removed" | "moved" | "edited";
export interface StructuredSide {
  readonly area: "draft" | "stash" | "document";
  readonly parentId: string | null;
  readonly index: number;
  readonly content: unknown;
}
export interface StructuredChange {
  readonly surface: StructuredSurface;
  readonly entityId: string;
  readonly kinds: readonly StructuredKind[];
  readonly before: StructuredSide | null;
  readonly after: StructuredSide | null;
  readonly fields: readonly string[];
}

const surfaces: readonly StructuredSurface[] = [
  "document", "section", "row", "visual", "overlay", "supporting_item",
  "transition", "audio_cue", "reference", "stash_item",
];

// Exhaustive at compile time: every newly added document field needs an explicit owner.
const documentFieldOwners = {
  schemaVersion: "document", id: "document", projectId: "document", title: "document",
  scriptSettings: "document", activeDraft: "children",
  ideaOutline: "ignored", extras: "ignored", liveHeadSequence: "ignored",
  liveStateVector: "ignored", liveContentHash: "ignored", rowEditRevision: "ignored",
  stash: "children", stashSections: "children", stashOutline: "document", stashGroups: "document",
  introOutro: "document", stashResearchItems: "children", rowTransitions: "children", rowAudioSpans: "children",
  rowReferences: "children",
} as const satisfies Record<keyof ScriptDocumentV2, "document" | "children" | "ignored">;

type OwnContent = Record<string, unknown>;
type Entity = StructuredSide & { surface: StructuredSurface; entityId: string; content: OwnContent };

// Canonicalize the returned content as well as comparisons. Do not strip nested
// source/anchor version evidence: only the entity's own bookkeeping is ignored.
function canonicalContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalContent);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => byCodeUnit(a, b))
      .map(([key, item]) => [key, canonicalContent(item)]));
  }
  return value;
}

function ownContent(value: object, excluded: readonly string[] = []): OwnContent {
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== "version" && key !== "orderKey" && !excluded.includes(key))
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([key, item]) => [key, canonicalContent(item)]));
}

/** Parent and per-parent index of each saved Stash row, as the user sees it. */
function stashRowPlacements(document: ScriptDocumentV2): Map<string, { parentId: string | null; index: number }> {
  const bundleOf = new Map<string, string>();
  for (const bundle of document.stash ?? []) for (const block of bundle.rows) bundleOf.set(block.id, bundle.id);
  const sectionOf = new Map<string, string>();
  for (const section of document.stashSections ?? []) for (const rowId of section.rowIds) sectionOf.set(rowId, section.id);
  // Visible order: the canonical outline, else sectioned rows then unsectioned rows as stored.
  const ordered: { rowId: string; parentRowId: string | null; sectionId: string | null }[] = document.stashOutline
    ? document.stashOutline.filter(entry => bundleOf.has(entry.rowId))
    : [...bundleOf.keys()].map(rowId => ({ rowId, parentRowId: null, sectionId: sectionOf.get(rowId) ?? null }));
  if (!document.stashOutline) {
    const rank = (rowId: string): number => {
      const section = sectionOf.get(rowId);
      return section === undefined ? Number.MAX_SAFE_INTEGER
        : (document.stashSections ?? []).findIndex(candidate => candidate.id === section);
    };
    const within = (rowId: string): number => {
      const section = (document.stashSections ?? []).find(candidate => candidate.id === sectionOf.get(rowId));
      return section ? section.rowIds.indexOf(rowId) : 0;
    };
    ordered.sort((a, b) => rank(a.rowId) - rank(b.rowId) || within(a.rowId) - within(b.rowId));
  }
  const counts = new Map<string | null, number>();
  const result = new Map<string, { parentId: string | null; index: number }>();
  for (const entry of ordered) {
    // Note, section, or the shared unsectioned root; storage bundles are not parents.
    const parentId = entry.parentRowId ?? entry.sectionId ?? null;
    const index = counts.get(parentId) ?? 0;
    counts.set(parentId, index + 1);
    result.set(entry.rowId, { parentId, index });
  }
  // Defensive fallback for rows missing from an explicit outline: append to root.
  for (const rowId of bundleOf.keys()) if (!result.has(rowId)) {
    const index = counts.get(null) ?? 0;
    counts.set(null, index + 1);
    result.set(rowId, { parentId: null, index });
  }
  return result;
}

function entityTable(document: ScriptDocumentV2): Map<string, Entity> {
  const table = new Map<string, Entity>();
  const add = (surface: StructuredSurface, entityId: string, area: StructuredSide["area"],
    parentId: string | null, index: number, content: OwnContent): void => {
    const key = JSON.stringify([surface, entityId]);
    if (table.has(key)) throw new ProjectDocumentInputError("Duplicate semantic identity.");
    table.set(key, { surface, entityId, area, parentId, index, content });
  };
  const documentContent = Object.fromEntries(Object.entries(document).filter(([key]) =>
    documentFieldOwners[key as keyof ScriptDocumentV2] === "document"));
  // Bundle metadata has no independent display surface. Preserve it without
  // copying the rows or supporting items that have their own identities.
  const bundles = (document.stash ?? []).map(bundle => ownContent(bundle, ["rows", "supportingItems"]));
  if (bundles.length) documentContent.stash = bundles;
  add("document", document.id, "document", null, 0, ownContent(documentContent));

  type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
  const row = (block: Exclude<Block, { type: "section" }>, area: "draft" | "stash",
    parentId: string | null, index: number): void => {
    const content = ownContent(block, block.type === "narration"
      ? ["primaryVisualSequence", "overlayEvents", "unattachedVisuals"] : []);
    if (block.type === "narration") {
      const sequence = block.primaryVisualSequence;
      if (sequence) {
        // Return chips are structural parts of the row rather than separate
        // content cards. Preserve their position relative to content slots.
        content.primaryVisualSequence = ownContent(sequence, ["slots"]);
        const returns = sequence.slots.flatMap((slot, slotIndex) => slot.kind === "return"
          ? [{ index: slotIndex, ...ownContent(slot) }] : []);
        if (returns.length) content.returnSlots = returns;
        sequence.slots.forEach((slot, slotIndex) => {
          if (slot.kind === "content") add("visual", slot.id, area, block.id, slotIndex, ownContent(slot));
        });
      }
      (block.unattachedVisuals ?? []).forEach((visual, slotIndex) =>
        add("visual", visual.slotId, area, block.id, (sequence?.slots.length ?? 0) + slotIndex,
          ownContent(visual)));
      block.overlayEvents.forEach((overlay, overlayIndex) =>
        add("overlay", overlay.id, area, block.id, overlayIndex, ownContent(overlay)));
    }
    add("row", block.id, area, parentId, index, content);
  };
  let sectionId: string | null = null;
  document.activeDraft.blocks.forEach((block, index) => {
    if (block.type === "section") {
      sectionId = block.id;
      add("section", block.id, "draft", null, index, ownContent(block));
    } else row(block, "draft", sectionId, index);
  });
  document.activeDraft.supportingItems.forEach((item, index) =>
    add("supporting_item", item.id, "draft", null, index, ownContent(item)));
  let supportIndex = 0;
  // A saved row sits where the user sees it: under its note, else its Stash section,
  // else the shared unsectioned root. The outline (or legacy section rowIds) decides placement.
  const placements = stashRowPlacements(document);
  for (const bundle of document.stash ?? []) {
    for (const block of bundle.rows) {
      const place = placements.get(block.id)!;
      row(block, "stash", place.parentId, place.index);
    }
    bundle.supportingItems.forEach(item =>
      add("supporting_item", item.id, "stash", null, supportIndex++, ownContent(item)));
  }
  (document.stashSections ?? []).forEach((section, index) =>
    add("section", section.id, "stash", null, index, ownContent(section)));
  const researchCounts = new Map<string | null, number>();
  for (const item of document.stashResearchItems ?? []) {
    // The visible parent is the note when nested, else the Stash section; order is per parent.
    const parentId = item.noteRowId ?? item.sectionId ?? null;
    const index = researchCounts.get(parentId) ?? 0;
    researchCounts.set(parentId, index + 1);
    add("stash_item", item.id, "stash", parentId, index, ownContent(item));
  }
  for (const [surface, items] of [
    ["transition", document.rowTransitions ?? []],
    ["audio_cue", document.rowAudioSpans ?? []],
    ["reference", document.rowReferences ?? []],
  ] as const) {
    items.forEach((item, index) => add(surface, item.id, "draft", null, index, ownContent(item)));
  }
  return table;
}

// Draft headings are flat dividers, not row ownership containers. Only
// headings retained in both Drafts partition row movement comparisons.
// Keep actual parents and indices in the entity table for reported locations.
function draftMovementParents(table: Map<string, Entity>, other: Map<string, Entity>): Map<string, string | null> {
  const parents = new Map<string, string | null>();
  let parent: string | null = null;
  // The table inserts Draft blocks in script order (with their child entities).
  for (const [key, entity] of table) {
    if (entity.area !== "draft") continue;
    if (entity.surface === "section" && other.get(key)?.area === "draft") {
      parent = entity.entityId;
    } else if (entity.surface === "row") {
      parents.set(entity.entityId, parent);
    }
  }
  return parents;
}

function movementParent(entity: Entity, draftParents: Map<string, string | null>): string | null {
  return entity.surface === "row" && entity.area === "draft"
    ? draftParents.get(entity.entityId)!
    : entity.parentId;
}

function sameMovementParent(a: Entity, b: Entity,
  leftParents: Map<string, string | null>, rightParents: Map<string, string | null>): boolean {
  return a.area === b.area && movementParent(a, leftParents) === movementParent(b, rightParents);
}

/** Keep a maximum common subsequence within each retained sibling group.
 * Orient the two sequences lexicographically to make tie choices symmetric
 * when the comparison direction is reversed. */
function movedWithinParents(left: Map<string, Entity>, right: Map<string, Entity>,
  leftParents: Map<string, string | null>, rightParents: Map<string, string | null>): Set<string> {
  const groups = new Map<string, string[]>();
  for (const [key, a] of left) {
    const b = right.get(key);
    if (!b || !sameMovementParent(a, b, leftParents, rightParents)) continue;
    const group = JSON.stringify([a.surface, a.area, movementParent(a, leftParents)]);
    const members = groups.get(group) ?? [];
    members.push(key);
    groups.set(group, members);
  }
  const moved = new Set<string>();
  for (const members of groups.values()) {
    const ordered = (table: Map<string, Entity>) => [...members].sort((a, b) =>
      table.get(a)!.index - table.get(b)!.index || byCodeUnit(a, b));
    let first = ordered(left);
    let second = ordered(right);
    if (byCodeUnit(JSON.stringify(first), JSON.stringify(second)) > 0) [first, second] = [second, first];
    const positions = new Map(first.map((key, index) => [key, index]));
    const tails: number[] = [];
    const previous: number[] = [];
    second.forEach((key, index) => {
      const position = positions.get(key)!;
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (positions.get(second[tails[mid]!]!)! < position) low = mid + 1;
        else high = mid;
      }
      previous[index] = low === 0 ? -1 : tails[low - 1]!;
      tails[low] = index;
    });
    const kept = new Set<string>();
    for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]!) kept.add(second[index]!);
    for (const key of members) if (!kept.has(key)) moved.add(key);
  }
  return moved;
}

function structuredSide(entity: Entity | undefined): StructuredSide | null {
  if (!entity) return null;
  const { area, parentId, index, content } = entity;
  return { area, parentId, index, content };
}

/** Stable surface order, then after position (before position for removals),
 * then code-unit ID order. Never mutate either saved snapshot. */
export function compareDocumentsStructured(before: ScriptDocumentV2, after: ScriptDocumentV2): StructuredChange[] {
  if (before.id !== after.id || before.projectId !== after.projectId) {
    throw new ProjectDocumentInputError("Cannot compare different documents.");
  }
  const left = entityTable(before);
  const right = entityTable(after);
  const leftParents = draftMovementParents(left, right);
  const rightParents = draftMovementParents(right, left);
  const reordered = movedWithinParents(left, right, leftParents, rightParents);
  const changes: StructuredChange[] = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(key);
    const b = right.get(key);
    const entity = (b ?? a)!;
    const kinds: StructuredKind[] = [];
    const fields = a && b ? changedFields(a.content, b.content) : [];
    if (!a) kinds.push("added");
    else if (!b) kinds.push("removed");
    else {
      if (!sameMovementParent(a, b, leftParents, rightParents) || reordered.has(key)) kinds.push("moved");
      if (fields.length) kinds.push("edited");
    }
    if (kinds.length) changes.push({ surface: entity.surface, entityId: entity.entityId,
      kinds, before: structuredSide(a), after: structuredSide(b), fields });
  }
  return changes.sort((a, b) => surfaces.indexOf(a.surface) - surfaces.indexOf(b.surface) ||
    (a.after ?? a.before)!.index - (b.after ?? b.before)!.index || byCodeUnit(a.entityId, b.entityId));
}

type PresenterRow = Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }>;
const presenterSummaries = [
  ["presenterReadings", "Chose takes", "Cleared take choices", "Changed take choices"],
  ["presenterPickups", "Marked for pickup", "Cleared a pickup mark", "Changed a pickup"],
  ["presenterCuts", "Flagged or settled a cut", "Cleared a cut's flag or setting", "Changed a cut's flag or setting"],
  ["presenterShortlist", "Shortlisted a take", "Removed a take from the shortlist", "Changed the shortlist"],
] as const satisfies readonly (readonly [keyof PresenterRow, string, string, string])[];

/** What changed about takes, when nothing else in the script did. */
function summarizePresenterChoices(rows: readonly StructuredChange[], excerpt: (value: unknown) => string): string | null {
  const known = new Set<string>(presenterSummaries.map(([field]) => field));
  if (!rows.every(change => change.kinds.length === 1 && change.kinds[0] === "edited" &&
    change.fields.length > 0 && change.fields.every(field => known.has(field)))) return null;
  const content = (side: StructuredSide | null) => (side?.content ?? {}) as Partial<PresenterRow>;
  const said = presenterSummaries.flatMap(([field, added, removed, changed]) => {
    const touched = rows.filter(change => change.fields.includes(field));
    if (!touched.length) return [];
    const ids = (side: StructuredSide | null) => (content(side)[field] ?? []).map(item => item.id);
    const onlyIn = (one: StructuredSide | null, other: StructuredSide | null) =>
      ids(one).some(id => !ids(other).includes(id));
    // One rule for takes: a word gained a choice when it now uses another reading,
    // from an item that was not already saved for that word. So the parts left by
    // a clear, and a merged choice that applies once the other is cleared, are not
    // new. IDs decide when no word changed.
    const used = (row: Partial<PresenterRow>) => field !== "presenterReadings" ? [] :
      [...presenterWordChoicesV2(row as PresenterRow)].map(([wordId, { choice, position }]) => {
        const use = [wordId, choice.readingId, position, choice.chosenBy].join(" ");
        return { use, saved: use + " " + choice.id };
      });
    const differs = touched.map(({ before, after }) => {
      const row = content(before);
      const [was, now] = [used(row), used(content(after))];
      const [usedBefore, usedAfter] = [was, now].map(words => new Set(words.map(({ use }) => use)));
      const savedBefore = new Set((row.presenterReadings ?? [])
        .flatMap(item => used({ ...row, presenterReadings: [item] })).map(({ saved }) => saved));
      const words = { gained: now.some(({ use, saved }) => !usedBefore!.has(use) && !savedBefore.has(saved)),
        lost: was.some(({ use }) => !usedAfter!.has(use)) };
      return words.gained || words.lost ? words : { gained: onlyIn(after, before), lost: onlyIn(before, after) };
    });
    const gained = differs.some(change => change.gained);
    const lost = differs.some(change => change.lost);
    // Choosing a take usually replaces another, so gaining one is choosing.
    return [gained && (!lost || field === "presenterReadings") ? added : lost && !gained ? removed : changed];
  });
  const text = rows.length === 1 ? excerpt(content(rows[0]!.after).text) : "";
  const where = rows.length > 1 ? " in " + rows.length + " rows" : text ? " in “" + text + "”" : "";
  return said.map((part, index) => index ? part[0]!.toLowerCase() + part.slice(1) : part).join(", ") + where;
}

/** A bounded, factual description of two adjacent saved snapshots, not an operation log. */
export function summarizeRevisionChange(before: ScriptDocumentV2, after: ScriptDocumentV2): string {
  const changes = compareDocumentsStructured(before, after);
  if (!changes.length) return "Saved revision";
  const rows = changes.filter(change => change.surface === "row");
  const excerpt = (value: unknown): string => {
    if (typeof value !== "string") return "";
    const text = value.replace(/\s+/gu, " ").trim();
    if (Array.from(text).length <= 60) return text;
    // Keep the existing code-point budget, but never split a joined grapheme.
    let prefix = "", remaining = 59;
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
      const size = Array.from(segment).length;
      if (size > remaining) break;
      prefix += segment;
      remaining -= size;
    }
    return prefix + "…";
  };
  if (rows.length === changes.length && rows.every(change =>
    change.kinds.length === 1 && change.kinds[0] === "moved")) {
    const parent = rows[0]?.after?.parentId;
    if (parent && rows.every(change => change.before?.area === "draft" &&
        change.after?.area === "draft" && change.before.parentId === parent &&
        change.after.parentId === parent)) {
      const heading = after.activeDraft.blocks.find(block => block.type === "section" && block.id === parent);
      if (heading?.type === "section" && excerpt(heading.title)) return "Sorted rows in " + excerpt(heading.title);
    }
    return "Reordered rows";
  }
  if (changes.length === 1) {
    const change = changes[0]!;
    if (change.surface === "row" && change.kinds.length === 1 && change.kinds[0] === "edited" &&
        change.fields.includes("text")) {
      const content = change.before?.content as { text?: unknown } | undefined;
      const text = excerpt(content?.text);
      if (text) return "Edited “" + text + "”";
    }
    if (change.surface === "document") {
      if (change.fields.length === 1 && change.fields[0] === "title") return "Updated script title";
      if (change.fields.length === 1 && change.fields[0] === "scriptSettings") return "Updated script settings";
      return "Updated script details";
    }
  }
  if (rows.length === changes.length) {
    const choices = summarizePresenterChoices(rows, excerpt);
    if (choices) return choices;
    if (rows.every(change => change.kinds.length === 1 && change.kinds[0] === "edited"))
      return "Edited " + (rows.length === 1 ? "1 row" : rows.length + " rows");
    if (rows.every(change => change.kinds.length === 1 && change.kinds[0] === "added"))
      return "Added " + (rows.length === 1 ? "1 row" : rows.length + " rows");
    if (rows.every(change => change.kinds.length === 1 && change.kinds[0] === "removed"))
      return "Removed " + (rows.length === 1 ? "1 row" : rows.length + " rows");
  }
  return "Updated script (" + changes.length + (changes.length === 1 ? " change)" : " changes)");
}
