import type { NarrationBlockV2, WordInpointAnchor } from "./generated/contracts-v2.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { wordIndexV2 } from "./authoring-v2-validation.js";

export type SpotlightChange = Readonly<{ groupId: string; direction: "on" | "off" }>;
export type SpotlightCue = Readonly<{
  id: string;
  anchor: Readonly<WordInpointAnchor>;
  changes: readonly SpotlightChange[];
}>;
export type SpotlightState = { kind: "normal_page" } |
  { kind: "bright_groups"; groupIds: string[] };

export interface SpotlightInput {
  row: NarrationBlockV2;
  /** Half-open indices into the row's spoken tokens, not raw token or frame indices. */
  startTokenIndex: number;
  endTokenIndexExclusive: number;
  /** Reviewed group identities from the caller's pinned Page revision. */
  groupIds: readonly string[];
  cues: readonly SpotlightCue[];
  fadeMs: number;
}

export interface SpotlightTransition {
  cueId: string;
  anchor: WordInpointAnchor;
  wordIndex: number;
  fadeMs: number;
  on: string[];
  off: string[];
  /** Saved changes that currently have no effect, as in S16 r6. */
  inactiveGroupIds: string[];
  state: SpotlightState;
}

export type SpotlightFailureCode =
  | "SPOTLIGHT_PLACEMENT_INVALID"
  | "SPOTLIGHT_FADE_INVALID"
  | "SPOTLIGHT_GROUPS_INVALID"
  | "SPOTLIGHT_DUPLICATE_CUE"
  | "SPOTLIGHT_CUE_NOT_FOUND"
  | "SPOTLIGHT_ANCHOR_STALE"
  | "SPOTLIGHT_ANCHOR_OUTSIDE"
  | "SPOTLIGHT_DUPLICATE_WORD"
  | "SPOTLIGHT_EMPTY_CUE"
  | "SPOTLIGHT_GROUP_UNRESOLVED"
  | "SPOTLIGHT_CHANGE_INVALID";

export type SpotlightFailure = { ok: false; code: SpotlightFailureCode; cueId?: string; groupId?: string };
export type SpotlightPlan = SpotlightFailure | {
  ok: true;
  initial: SpotlightState;
  transitions: SpotlightTransition[];
};

export type SpotlightCueEdit =
  | { kind: "attach"; cueId: string; anchor: Readonly<WordInpointAnchor>; groupIds: readonly string[] }
  | { kind: "add_groups"; cueId: string; groupIds: readonly string[] }
  | { kind: "move"; cueId: string; anchor: Readonly<WordInpointAnchor> }
  | { kind: "delete"; cueId: string };

export type SpotlightEditResult = SpotlightFailure | {
  ok: true;
  cues: SpotlightCue[];
  plan: Extract<SpotlightPlan, { ok: true }>;
};

function fail(code: SpotlightFailureCode, cueId?: string, groupId?: string): SpotlightFailure {
  return {
    ok: false, code,
    ...(cueId === undefined ? {} : { cueId }),
    ...(groupId === undefined ? {} : { groupId }),
  };
}

function state(active: ReadonlySet<string>): SpotlightState {
  return active.size === 0
    ? { kind: "normal_page" }
    : { kind: "bright_groups", groupIds: [...active].sort() };
}

/**
 * Project saved S16 r6 cues from an initially normal Page. All anchors and group
 * references must resolve before any plan is returned. A cue's effective on/off
 * sets share one word point; redundant saved directions are reported as inactive,
 * not inverted or removed. No implicit cue at the placement end, no word times
 * invented here, and no mutation of saved intent.
 */
export function planSpotlightCues(input: SpotlightInput): SpotlightPlan {
  const { row, startTokenIndex: start, endTokenIndexExclusive: end, fadeMs } = input;
  if (row.state !== "active" || row.plainDirection === true ||
      !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end <= start || end > spokenTokensV2(row).length) {
    return fail("SPOTLIGHT_PLACEMENT_INVALID");
  }
  if (!Number.isSafeInteger(fadeMs) || fadeMs < 0) return fail("SPOTLIGHT_FADE_INVALID");

  const groups = new Set(input.groupIds);
  if (groups.size !== input.groupIds.length || input.groupIds.some((id) => !id.trim())) {
    return fail("SPOTLIGHT_GROUPS_INVALID");
  }
  const ids = new Set<string>();
  const words = new Set<number>();
  const ordered: { cue: SpotlightCue; index: number }[] = [];
  for (const cue of input.cues) {
    if (!cue.id.trim() || ids.has(cue.id)) return fail("SPOTLIGHT_DUPLICATE_CUE", cue.id);
    ids.add(cue.id);
    const { anchor } = cue;
    const index = anchor.affinity === "before" &&
      Number.isSafeInteger(anchor.anchorVersion) && anchor.anchorVersion > 0
      ? wordIndexV2(anchor, row) : null;
    if (index === null || index < 0) return fail("SPOTLIGHT_ANCHOR_STALE", cue.id);
    if (index < start || index >= end) return fail("SPOTLIGHT_ANCHOR_OUTSIDE", cue.id);
    if (words.has(index)) return fail("SPOTLIGHT_DUPLICATE_WORD", cue.id);
    words.add(index);

    if (cue.changes.length === 0) return fail("SPOTLIGHT_EMPTY_CUE", cue.id);
    const seen = new Set<string>();
    for (const change of cue.changes) {
      if (!groups.has(change.groupId)) return fail("SPOTLIGHT_GROUP_UNRESOLVED", cue.id, change.groupId);
      if (seen.has(change.groupId) || (change.direction !== "on" && change.direction !== "off")) {
        return fail("SPOTLIGHT_CHANGE_INVALID", cue.id, change.groupId);
      }
      seen.add(change.groupId);
    }
    ordered.push({ cue, index });
  }

  ordered.sort((a, b) => a.index - b.index);
  const active = new Set<string>();
  const transitions: SpotlightTransition[] = [];
  for (const { cue, index } of ordered) {
    const on: string[] = [];
    const off: string[] = [];
    const inactiveGroupIds: string[] = [];
    for (const change of cue.changes) {
      if (change.direction === "on" && !active.has(change.groupId)) {
        active.add(change.groupId);
        on.push(change.groupId);
      } else if (change.direction === "off" && active.delete(change.groupId)) {
        off.push(change.groupId);
      } else {
        inactiveGroupIds.push(change.groupId);
      }
    }
    transitions.push({
      cueId: cue.id,
      anchor: { ...cue.anchor },
      wordIndex: index,
      fadeMs,
      on: on.sort(),
      off: off.sort(),
      inactiveGroupIds: inactiveGroupIds.sort(),
      state: state(active),
    });
  }
  return { ok: true, initial: { kind: "normal_page" }, transitions };
}

/**
 * Atomic saved-cue edits following S16 r6. First attachment (including a new
 * group on an assigned cue) derives direction from the state strictly before
 * its word. Moving an assigned cue keeps its saved directions: the destination's
 * preceding state determines which take effect, and inactive directions can
 * become effective again. Deleting a cue also removes changes that were effective
 * before deletion but have become inactive, and drops any resulting empty cues.
 * Existing inactive changes are retained. Unassigned UI drafts are not saved cues.
 *
 * Fail closed on invalid original or proposed cues, including unresolved groups
 * in the pinned Page revision; no partial edits or silent reassignment. Successful
 * results are detached copies ordered by script word, with changes sorted by ID.
 * #169 can consume the plan's anchor, effective on/off sets and caller-provided
 * fadeMs; inactive changes are not fades. The caller owns real frame mapping,
 * persistence, revision checks, framing and matte/Resolve materialization.
 */
export function editSpotlightCues(input: SpotlightInput, edit: SpotlightCueEdit): SpotlightEditResult {
  const original = planSpotlightCues(input);
  if (!original.ok) return original;
  const existing = input.cues.find((cue) => cue.id === edit.cueId);
  if (edit.kind === "attach" && existing) return fail("SPOTLIGHT_DUPLICATE_CUE", edit.cueId);
  if (edit.kind !== "attach" && !existing) return fail("SPOTLIGHT_CUE_NOT_FOUND", edit.cueId);

  let cues = [...input.cues];
  if (edit.kind === "attach" || edit.kind === "add_groups") {
    // Validate the entire proposal before deriving directions. Placeholder on
    // directions are valid for validation, but never escape into the saved edit.
    if (!edit.groupIds.length) return fail("SPOTLIGHT_EMPTY_CUE", edit.cueId);
    const anchor = edit.kind === "attach" ? edit.anchor : existing!.anchor;
    const changes: SpotlightChange[] = edit.groupIds.map((groupId) => ({ groupId, direction: "on" }));
    const candidate: SpotlightCue = {
      id: edit.cueId, anchor, changes: [...(existing?.changes ?? []), ...changes],
    };
    cues = [...cues.filter((cue) => cue.id !== edit.cueId), candidate];
    const proposed = planSpotlightCues({ ...input, cues });
    if (!proposed.ok) return proposed;
    const index = proposed.transitions.find((transition) => transition.cueId === edit.cueId)!.wordIndex;
    const preceding = original.transitions.filter((transition) => transition.wordIndex < index).at(-1)?.state;
    const active = new Set(preceding?.kind === "bright_groups" ? preceding.groupIds : []);
    cues = cues.map((cue) => cue.id === edit.cueId ? {
      ...cue,
      changes: [...(existing?.changes ?? []), ...changes.map(({ groupId }): SpotlightChange => ({
        groupId, direction: active.has(groupId) ? "off" : "on",
      }))],
    } : cue);
  } else if (edit.kind === "move") {
    cues = cues.map((cue) => cue.id === edit.cueId ? { ...cue, anchor: edit.anchor } : cue);
  } else {
    cues = cues.filter((cue) => cue.id !== edit.cueId);
    const afterDeletion = planSpotlightCues({ ...input, cues });
    if (!afterDeletion.ok) return afterDeletion;
    const previouslyInactive = new Map(original.transitions.map((transition) =>
      [transition.cueId, new Set(transition.inactiveGroupIds)]));
    const nowInactive = new Map(afterDeletion.transitions.map((transition) =>
      [transition.cueId, new Set(transition.inactiveGroupIds)]));
    // Removing a no-op cannot change any later state; one pass is sufficient.
    cues = cues.map((cue) => ({ ...cue, changes: cue.changes.filter(({ groupId }) =>
      !nowInactive.get(cue.id)?.has(groupId) || previouslyInactive.get(cue.id)?.has(groupId)),
    })).filter((cue) => cue.changes.length > 0);
  }

  const plan = planSpotlightCues({ ...input, cues });
  if (!plan.ok) return plan;
  const byId = new Map(cues.map((cue) => [cue.id, cue]));
  return {
    ok: true,
    cues: plan.transitions.map(({ cueId }) => {
      const cue = byId.get(cueId)!;
      return {
        id: cue.id,
        anchor: { ...cue.anchor },
        changes: cue.changes.map((change) => ({ ...change })).sort((a, b) =>
          a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0),
      };
    }),
    plan,
  };
}
