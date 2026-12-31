/** Which picture is on screen for each spoken word of a row. The live editor's
 * browser bundle uses this, and its page forbids eval: import nothing here that
 * compiles a schema (the projection and the boundary evidence do). */
import type { ContentSlot, NarrationBlockV2, ReturnSlot } from "./generated/contracts-v2.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { wordCoverageOffsetV2 } from "./authoring-v2-validation.js";

export type RootSlot = ContentSlot & {
  relation: Extract<ContentSlot["relation"], { kind: "base" | "sequential" }>;
};

export interface RootGroup {
  root: RootSlot;
  rootIndex: number;
  children: ContentSlot[];
  returnIndex?: number;
  returnSlot?: ReturnSlot;
  endIndex: number;
  nextRootIndex?: number;
}

export function rootGroups(slots: (ContentSlot | ReturnSlot)[]): RootGroup[] {
  return slots.flatMap((slot, rootIndex) => {
    if (slot.kind !== "content" || slot.relation.kind === "cutaway") return [];
    const root = slot as RootSlot;
    const children: ContentSlot[] = [];
    let cursor = rootIndex + 1;
    while (cursor < slots.length) {
      const candidate = slots[cursor]!;
      if (candidate.kind !== "content" || candidate.relation.kind !== "cutaway" || candidate.relation.parentSlotId !== root.id) break;
      children.push(candidate);
      cursor += 1;
    }
    const possibleReturn = children.length > 0 ? slots[cursor] : undefined;
    const returnSlot = possibleReturn?.kind === "return" && possibleReturn.parentSlotId === root.id
      ? possibleReturn
      : undefined;
    const nextIndex = returnSlot ? cursor + 1 : cursor;
    const nextRootIndex = nextIndex < slots.length && slots[nextIndex]!.kind === "content" && slots[nextIndex]!.relation.kind !== "cutaway"
      ? nextIndex
      : undefined;
    return [{
      root,
      rootIndex,
      children,
      ...(returnSlot ? { returnSlot, returnIndex: cursor } : {}),
      endIndex: returnSlot ? cursor : cursor - 1,
      ...(nextRootIndex !== undefined ? { nextRootIndex } : {}),
    }];
  });
}

export function slotStart(slot: ContentSlot, row: NarrationBlockV2): number | null {
  if (slot.boundaryBefore.kind === "row_start") return 0;
  return (slot.boundaryBefore.kind === "spoken_word" || slot.boundaryBefore.kind === "audible_word_end")
    ? wordCoverageOffsetV2(slot.boundaryBefore.anchor, row)
    : null;
}

function activeRootAt(groups: RootGroup[], row: NarrationBlockV2, tokenIndex: number): RootGroup | undefined {
  let active: RootGroup | undefined;
  for (const group of groups) {
    const start = slotStart(group.root, row);
    if (start === null) return undefined;
    if (start > tokenIndex) break;
    active = group;
  }
  if (!active) return undefined;
  return active;
}

/** One entry per spoken word: the content slot shown over it, or null when its extent is unresolved. */
export function primaryCoverageV2(row: NarrationBlockV2): (ContentSlot | null)[] {
  const slots = row.primaryVisualSequence?.slots ?? [];
  const words = spokenTokensV2(row);
  const groups = rootGroups(slots);
  const extents = new Map(groups.map((group) => {
    const nextRoot = group.nextRootIndex === undefined ? undefined : slots[group.nextRootIndex];
    const children = group.children.map((slot, index) => {
      const next = group.children[index + 1];
      const end = next ? slotStart(next, row)
        : group.returnSlot?.inpoint ? wordCoverageOffsetV2(group.returnSlot.inpoint, row) : null;
      return { slot, start: slotStart(slot, row), end };
    });
    return [group, { start: slotStart(group.root, row),
      end: nextRoot?.kind === "content" ? slotStart(nextRoot, row) : words.length, children }] as const;
  }));
  return words.map((_, index) => {
    const group = activeRootAt(groups, row, index);
    const extent = group && extents.get(group);
    if (!extent || extent.start === null || extent.end === null || index < extent.start || index >= extent.end) return null;
    const child = extent.children.find(({ start, end }) => start !== null && index >= start && (end === null || index < end));
    // A cutaway with no known end hides where its parent resumes.
    if (child) return child.end === null ? null : child.slot;
    const last = extent.children.at(-1);
    if (last && group.returnSlot?.inpoint === null && last.start !== null && index >= last.start) return null;
    return group.root;
  });
}
