import { isDeepStrictEqual } from "node:util";

import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";

type ObjectValue = Record<string, unknown>;
type Entity = { key: string; value: ObjectValue };
type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];

class IncompatibleExtrasHistory extends Error {}

function isObject(value: unknown): value is ObjectValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entities(values: unknown[]): Entity[] | null {
  const entries: Entity[] = [];
  const keys = new Set<string>();
  for (const value of values) {
    if (!isObject(value)) return null;
    // Stash outline entries use rowId, while the other authored lists use id.
    const key = value.id ?? value.rowId;
    if (typeof key !== "string" || keys.has(key)) return null;
    entries.push({ key, value });
    keys.add(key);
  }
  return entries;
}

function nextRetained(entries: Entity[], retained: Set<string>): Array<string | undefined> {
  const next = new Array<string | undefined>(entries.length);
  let key: string | undefined;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    next[index] = key;
    if (retained.has(entries[index]!.key)) key = entries[index]!.key;
  }
  return next;
}

function draftSections(entries: Entity[]): Map<string, string | null> {
  const result = new Map<string, string | null>();
  let section = null;
  for (const { key, value } of entries) {
    result.set(key, section);
    if (value.type === "section") section = key;
  }
  return result;
}

// Shared entities keep their current order. An inserted/removed run must
// still have a provable gap in the original section of the Draft.
function applyList(from: Entity[], to: Entity[], current: Entity[], draft: boolean): unknown[] {
  const before = new Map(from.map(({ key, value }) => [key, value]));
  const after = new Map(to.map(({ key, value }) => [key, value]));
  const positions = new Map(current.map(({ key }, index) => [key, index]));
  const retained = new Set(from.filter(({ key }) => after.has(key)).map(({ key }) => key));
  if (!isDeepStrictEqual([...retained], to.filter(({ key }) => retained.has(key)).map(({ key }) => key))) {
    throw new IncompatibleExtrasHistory();
  }
  const currentSections = draft ? draftSections(current) : null;
  const fromSections = draft ? draftSections(from) : null;
  const toSections = draft ? draftSections(to) : null;
  const surviving = new Set([...retained].filter((key) => positions.has(key)));
  const nextBefore = nextRetained(from, surviving);
  const nextAfter = nextRetained(to, surviving);
  let previous: string | undefined;
  let lastRemoval = -1;
  for (const [index, { key, value }] of from.entries()) {
    if (surviving.has(key)) {
      previous = key;
      lastRemoval = -1;
    }
    if (after.has(key)) continue;
    const currentIndex = positions.get(key);
    const next = nextBefore[index];
    if (currentIndex === undefined || currentIndex <= lastRemoval || !isDeepStrictEqual(current[currentIndex]?.value, value) ||
        (previous !== undefined && positions.get(previous)! >= currentIndex) ||
        (next !== undefined && positions.get(next)! <= currentIndex) ||
        (draft && currentSections!.get(key) !== fromSections!.get(key))) {
      throw new IncompatibleExtrasHistory();
    }
    lastRemoval = currentIndex;
  }
  const insertions = new Map<number, ObjectValue[]>();
  previous = undefined;
  for (const [index, { key, value }] of to.entries()) {
    if (surviving.has(key)) previous = key;
    if (before.has(key)) continue;
    const next = nextAfter[index];
    const left = previous === undefined ? -1 : positions.get(previous)!;
    const right = next === undefined ? current.length : positions.get(next)!;
    const slot = previous === undefined ? right : left + 1;
    if (positions.has(key) || left >= right || (retained.size && !surviving.size)) {
      throw new IncompatibleExtrasHistory();
    }
    if (draft) {
      const preceding = current[slot - 1];
      const section = preceding?.value.type === "section" ? preceding.key : preceding ? currentSections!.get(preceding.key) : null;
      if (value.type === "section" || section !== toSections!.get(key)) throw new IncompatibleExtrasHistory();
    }
    const group = insertions.get(slot) ?? [];
    group.push(value);
    insertions.set(slot, group);
  }
  const result = current.flatMap(({ key, value }, index) => {
    const inserted = insertions.get(index) ?? [];
    if (before.has(key) && !after.has(key)) return inserted;
    return [...inserted, applyChange(before.get(key), after.get(key), value)];
  });
  return result.concat(insertions.get(current.length) ?? []);
}

function applyChange(from: unknown, to: unknown, current: unknown, draft = false): unknown {
  if (isDeepStrictEqual(from, to)) return current;
  if (isDeepStrictEqual(from, current)) return to;
  if (isObject(from) && isObject(to) && isObject(current)) {
    const result = { ...current };
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const value = applyChange(from[key], to[key], current[key]);
      if (value === undefined) delete result[key];
      else result[key] = value;
    }
    return result;
  }
  if ((from === undefined || Array.isArray(from)) && (to === undefined || Array.isArray(to)) &&
      (current === undefined || Array.isArray(current))) {
    const before = entities(from ?? []), after = entities(to ?? []), latest = entities(current ?? []);
    if (before && after && latest) {
      const result = applyList(before, after, latest, draft);
      return result.length || to !== undefined ? result : undefined;
    }
  }
  throw new IncompatibleExtrasHistory();
}

function errors(document: ScriptDocumentV2): Map<string, number> {
  const existing = new Map<string, number>();
  for (const item of validateScriptDocumentV2(document).diagnostics) {
    if (item.severity === "warning") continue;
    const path = item.jsonPath.replace(/^\/activeDraft\/(blocks|supportingItems)\/(\d+)(?=\/|$)/u,
      (_match, collection: "blocks" | "supportingItems", index: string) =>
        `/activeDraft/${collection}/${document.activeDraft[collection][Number(index)]?.id ?? index}`);
    const key = JSON.stringify([item.code, item.blockId, item.entityId, item.message, path]);
    existing.set(key, (existing.get(key) ?? 0) + 1);
  }
  return existing;
}

function savedRows(document: ScriptDocumentV2): Map<string, Block> {
  return new Map([...document.activeDraft.blocks, ...(document.stash ?? []).flatMap((bundle) => bundle.rows)]
    .map((row) => [row.id, row]));
}

/**
 * Undo a "Use current" saved with its Restore (#2229), around other people's later edits.
 * A clip's range is several fields, so merging a later edit to the same row could mix two
 * versions of it: every row the revision wrote must still be exactly as it left it.
 */
export function undoResearchFollowUp(
  after: ScriptDocumentV2, before: ScriptDocumentV2, current: ScriptDocumentV2,
): ScriptDocumentV2 | null {
  const old = savedRows(before), now = savedRows(current);
  for (const [id, row] of savedRows(after)) {
    if (!isDeepStrictEqual(row, old.get(id)) && !isDeepStrictEqual(row, now.get(id))) return null;
  }
  return applyExtrasHistory(after, before, current);
}

/** Reverse only the write-set of an actual, validated Extras revision. */
export function applyExtrasHistory(
  from: ScriptDocumentV2, to: ScriptDocumentV2, current: ScriptDocumentV2,
): ScriptDocumentV2 | null {
  const revision = current.rowEditRevision ?? 0;
  if (revision >= Number.MAX_SAFE_INTEGER) return null;
  try {
    const { activeDraft: fromDraft, ...before } = from;
    const { activeDraft: toDraft, ...after } = to;
    delete before.rowEditRevision;
    delete after.rowEditRevision;
    const { activeDraft: currentDraft, ...latest } = current;
    const next = {
      ...applyChange(before, after, latest) as typeof latest,
      activeDraft: {
        ...currentDraft,
        blocks: applyChange(fromDraft.blocks, toDraft.blocks, currentDraft.blocks, true) as Block[],
        supportingItems: applyChange(fromDraft.supportingItems, toDraft.supportingItems,
          currentDraft.supportingItems) as typeof currentDraft.supportingItems,
      },
      rowEditRevision: revision + 1,
    };
    const oldErrors = errors(current);
    for (const [error, count] of errors(next)) if (count > (oldErrors.get(error) ?? 0)) return null;
    return next;
  } catch (error) {
    if (error instanceof IncompatibleExtrasHistory) return null;
    throw error;
  }
}
