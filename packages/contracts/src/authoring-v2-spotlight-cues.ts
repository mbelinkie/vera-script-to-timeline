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
