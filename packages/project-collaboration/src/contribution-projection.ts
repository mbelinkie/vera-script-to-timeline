import type {
  ContributionCutoff, ContributionEvidence, ContributionLocation, ContributionPage,
  ContributionRecord, ContributionStream, ContributionText,
} from "./contribution-evidence.js";

/**
 * Pure #788 boundary. The host supplies the already authorized semantic view
 * at the captured cutoff, not a new database read. Omission means unknown;
 * only an explicitly absent target establishes that a location is gone.
 * Collection + semantic ID remains stable across Script/Stash transfers.
 */
export interface CurrentContributionTarget {
  collection: string;
  semanticId: string;
  state: "present" | "absent" | "unknown";
  location: ContributionLocation | null;
  text?: ContributionText | null;
  contentId?: string | null;
  label?: string;
}

export interface ContributionProjectionRequest {
  pages: readonly ContributionPage[];
  current: readonly CurrentContributionTarget[];
  selfActorId: string;
  reviewed: ContributionCutoff;
  /** The authorized read must cover both this window and the reviewed cutoff. */
  window: {
    after?: ContributionCutoff;
    from?: string;
    to?: string;
    includeSelf: boolean;
  };
  actorId?: string | null;
  showRemoved: boolean;
  displayNames?: Readonly<Record<string, string>>;
  /** Stable continuation in the same captured view and filter. */
  afterReferenceId?: string;
  limit?: number;
}

type PartState = "current" | "removed" | "overwritten" | "unknown";
type EntityEvidence = Extract<ContributionEvidence, { kind: "entity" }>;
type Token = ContributionText["tokens"][number];

export interface ContributionPart {
  semanticId: string;
  collection: string;
  part: string;
  state: PartState;
  location: ContributionLocation | null;
  interval: { startOffset: number; endOffset: number } | null;
  /** A removed script row: the row still in the script that it stood after (null: above them all), and its turn among others there. */
  former?: { after: string | null; order: number };
}

export interface ProjectedContributionReference extends ContributionRecord {
  referenceId: string;
  removed: boolean;
  label: string;
  parts: readonly ContributionPart[];
  /** All normalized facts in this atomic count, retained as inert evidence. */
  records: readonly ContributionRecord[];
}

interface Summary {
  referenceId: string;
  actorId: string;
  text: string;
  records: readonly ContributionRecord[];
  /** Overwritten summaries only: a later edit by the reader is proven to have replaced part of this (r36 decision 71). */
  replacedBySelf?: boolean;
}

export interface ContributionProjection {
  selfActorId: string;
  boundaryToken: string;
  cutoff: ContributionCutoff;
  coverage: ContributionPage["coverage"];
  gaps: ContributionPage["gaps"];
  pendingCount: number;
  rangeCount: number;
  contributors: { actorId: string; displayName: string; count: number }[];
  visibleReferences: ProjectedContributionReference[];
  removedSummaries: Summary[];
  overwrittenSummaries: Summary[];
  nextReferenceId: string | null;
}

const streamOrder: Record<ContributionStream, number> = { live: 0, document: 1, comment: 2 };
function position(cutoff: ContributionCutoff, stream: ContributionStream): number {
  return (stream === "live" ? cutoff.liveSequence : stream === "document" ? cutoff.documentRevision : cutoff.commentRevision) ?? 0;
}
function compare(a: ContributionRecord, b: ContributionRecord): number {
  return streamOrder[a.sourceCursor.stream] - streamOrder[b.sourceCursor.stream] ||
    a.sourceCursor.position - b.sourceCursor.position || a.sourceCursor.ordinal - b.sourceCursor.ordinal;
}
/**
 * Proven order between two operations, from evidence only. Within a stream the
 * position decides. A document record carries the live head it was saved from
 * (liveBasis), so every live operation at or below it came first. Nothing else
 * orders two streams: not a shared token ID or word, nor wall-clock time, nor
 * the stream sort order. A client record can likewise carry its incorporated document revision.
 */
function before(a: ContributionRecord, b: ContributionRecord): boolean {
  const left = a.sourceCursor, right = b.sourceCursor;
  if (left.stream === right.stream) return left.position < right.position;
  if (left.stream === "document" && right.stream === "live") {
    return b.documentBasis !== undefined && left.position <= b.documentBasis;
  }
  return left.stream === "live" && right.stream === "document" &&
    b.liveBasis !== undefined && left.position <= b.liveBasis;
}
function operation(record: ContributionRecord): string {
  return JSON.stringify([record.sourceCursor.stream, record.sourceCursor.position]);
}
function recordId(record: ContributionRecord): string {
  return JSON.stringify([record.sourceCursor.stream, record.sourceCursor.position, record.sourceCursor.ordinal]);
}
function targetKey(collection: string, semanticId: string): string {
  return JSON.stringify([collection, semanticId]);
}
function entityLocation(evidence: EntityEvidence): ContributionLocation | null {
  return evidence.after ?? evidence.before;
}
function tokenValue(text: ContributionText, token: Token): string {
  return text.value.slice(token.startOffset, token.endOffset);
}

interface TokenDiff {
  /** Tokens present in both versions with the same word: unchanged, even when rekeyed or moved. */
  pairs: { old: Token; next: Token }[];
  removed: Token[];
  added: Token[];
  ambiguous?: Set<Token>;
}

/**
 * Diff rule D. (a) A token ID present in both versions is the same slot: an
 * equal word is unchanged, a different word is an edit at that ID (the old word
 * is removed, the new one added). Those IDs are reserved. (b) Only tokens
 * whose IDs are absent from the other version may match by text alone, since a
 * save can regenerate IDs. That matching is one-to-one, only inside the
 * corresponding runs between two ordered anchors, and never when the anchors
 * were reordered. Do not turn a move or a bookkeeping-only rekey into edits.
 */
function changedTokens(before: ContributionText | null, after: ContributionText | null,
  rekeys?: [string, string][]): TokenDiff {
  if (before && after && rekeys?.length) {
    // Reserve proven successors BEFORE text matching, including identical duplicates.
    const links = new Map(rekeys);
    const original = new Map<Token, Token>();
    const tokens = before.tokens.map(old => {
      const id = links.get(old.id);
      if (!id) return old;
      const alias = { ...old, id };
      original.set(alias, old);
      return alias;
    });
    const diff = changedTokens({ ...before, tokens }, after);
    for (const pair of diff.pairs) pair.old = original.get(pair.old) ?? pair.old;
    diff.removed = diff.removed.map(token => original.get(token) ?? token);
    return diff;
  }
  if (before && after && before.value === after.value) {
    // Identical text: every word is unchanged. Only a retained ID (same word
    // under the same ID) pairs; regenerated IDs are never paired by position or
    // text, because identical words cannot be told apart.
    const nextById = new Map(after.tokens.map(token => [token.id, token]));
    const pairs: TokenDiff["pairs"] = [], takenOld = new Set<Token>(), takenNext = new Set<Token>();
    for (const old of before.tokens) {
      const match = nextById.get(old.id);
      if (match && !takenNext.has(match) && tokenValue(before, old) === tokenValue(after, match)) {
        pairs.push({ old, next: match }); takenOld.add(old); takenNext.add(match);
      }
    }
    return { pairs, removed: [], added: [] };
  }
  const old = before?.tokens ?? [];
  const next = after?.tokens ?? [];
  if (!before || !after || !old.length || !next.length) return { pairs: [], removed: old, added: next };
  const nextById = new Map(next.map(token => [token.id, token]));
  const pairs: TokenDiff["pairs"] = [];
  const unchangedOld = new Set<Token>(), unchangedNext = new Set<Token>();
  const reservedOld = new Set<Token>(), reservedNext = new Set<Token>();
  for (const token of old) {
    const match = nextById.get(token.id);
    if (!match) continue;
    reservedOld.add(token); reservedNext.add(match);
    if (tokenValue(before, token) === tokenValue(after, match)) {
      unchangedOld.add(token); unchangedNext.add(match); pairs.push({ old: token, next: match });
    }
  }
  const ambiguous = new Set<Token>();
  const anchors = old.filter(token => reservedOld.has(token));
  const nextIndex = new Map(next.map((token, index) => [token, index]));
  const anchorIndexes = anchors.map(token => nextIndex.get(nextById.get(token.id)!)!);
  if (anchorIndexes.every((index, at) => at === 0 || index > anchorIndexes[at - 1]!)) {
    const runs = (tokens: Token[], isAnchor: (token: Token) => boolean) => {
      const result: Token[][] = [[]];
      for (const token of tokens) { if (isAnchor(token)) result.push([]); else result.at(-1)!.push(token); }
      return result;
    };
    const oldRuns = runs(old, token => reservedOld.has(token));
    const nextRuns = runs(next, token => reservedNext.has(token));
    for (let run = 0; run < oldRuns.length; run++) {
      const freeOld = oldRuns[run]!, freeNext = nextRuns[run]!;
      // When one old copy could be either of two fresh equal words we
      // know the count delta, but cannot name a position for the addition.
      if (freeOld.length && freeNext.length > 1) {
        const existing = new Set(freeOld.map(t => tokenValue(before, t)));
        const seen = new Set<string>(), repeated = new Set<string>();
        for (const token of freeNext) {
          const value = tokenValue(after, token);
          if (existing.has(value) && seen.has(value)) repeated.add(value);
          seen.add(value);
        }
        for (const token of freeNext) if (repeated.has(tokenValue(after, token))) ambiguous.add(token);
      }
      const match = (a: number, b: number) => {
        unchangedOld.add(freeOld[a]!); unchangedNext.add(freeNext[b]!); pairs.push({ old: freeOld[a]!, next: freeNext[b]! });
      };
      let left = 0;
      while (left < freeOld.length && left < freeNext.length &&
          tokenValue(before, freeOld[left]!) === tokenValue(after, freeNext[left]!)) { match(left, left); left++; }
      let a = freeOld.length - 1, b = freeNext.length - 1;
      while (a >= left && b >= left && tokenValue(before, freeOld[a]!) === tokenValue(after, freeNext[b]!)) { match(a, b); a--; b--; }
    }
  }
  return {
    pairs,
    removed: old.filter(token => !unchangedOld.has(token)),
    ambiguous, added: next.filter(token => !unchangedNext.has(token)),
  };
}

interface WorkPart {
  record: ContributionRecord;
  target: string;
  key: string;
  view: ContributionPart;
  /** A removed word consumes a former attribution for the same token. */
  historical: boolean;
  ordinaryJoin?: true;
  /** The word occurrence this part inserted (or, when historical, ended). */
  occ?: Occurrence;
  /** A gap part: the occurrences on each side (null at an edge) and the token IDs they carry in the edit's text. */
  gap?: { left: GapEnd | null; right: GapEnd | null };
  /**
   * The current text verifiably holds this exact word (or gap), independent of
   * whether the target has a location. No inference can overwrite such a part.
   */
  verified?: boolean;
  /** Cached `operation(record)`. */
  op: string;
  /** Runs once every record is collected, so a word can resolve through a rekey carried by later saves. */
  finalize?: () => void;
}
interface GapEnd { occ: Occurrence; tokenId: string }
/**
 * One word as inserted by one record. A token ID is not an occurrence: the ID of
 * an edited or reinserted word can repeat. A word present before the first
 * record seen for its target in a stream starts a base occurrence.
 */
interface Occurrence {
  id: string;
  tokenId: string;
  value: string;
  /** A later version of its stream gave this word another ID. Nothing proves where it went, so it is unknown. */
  rekeyed?: true;
  /** Records whose ending of this occurrence was undone when the same ID and word came back. */
  revivedFrom?: Set<string>;
  /** The records that brought this occurrence back. */
  revivedBy?: ContributionRecord[];
}
interface Lineage {
  /** The text the previous record in this stream left. A different `beforeText` value breaks the chain. */
  value: string;
  byToken: Map<string, Occurrence>;
  /**
   * Occurrences this chain ended, by token ID, with the record that ended them.
   * Live word IDs come from a word's first character, so a keystroke beside a
   * word (type then Backspace, or delete then retype a space) ends it and then
   * brings back the same ID and word. That is the original word, not new typing.
   */
  ended: Map<string, { occ: Occurrence; by: string }>;
}
/**
 * Walk one stream's records for a target in position order, carrying each
 * matched word's occurrence across versions. A removed word ends its
 * occurrence, an added word starts one.
 */
function traceOccurrences(lineages: Map<string, Lineage>, key: string, record: ContributionRecord,
  before: ContributionText | null, after: ContributionText | null, diff: TokenDiff) {
  const id = recordId(record), stream = record.sourceCursor.stream;
  const previous = lineages.get(key);
  // A verified fold may update the active ID. Text equality alone cannot.
  const chained = previous !== undefined && before !== null && previous.value === before.value;
  const beforeOccurrence = new Map<Token, Occurrence>();
  const carried = new Set<Occurrence>();
  if (chained) {
    for (const token of before.tokens) {
      const known = previous.byToken.get(token.id);
      if (known?.value === tokenValue(before, token) && !carried.has(known)) { beforeOccurrence.set(token, known); carried.add(known); }
    }
  }
  for (const token of before?.tokens ?? []) {
    if (!beforeOccurrence.has(token)) {
      beforeOccurrence.set(token, { id: "base:" + stream + ":" + id + ":" + token.id, tokenId: token.id, value: tokenValue(before!, token) });
    }
  }
  const afterOccurrence = new Map<Token, Occurrence>();
  const links = record.evidence.kind === "entity" && record.evidence.rekeys
    ? new Map(record.evidence.rekeys) : undefined;
  const paired = new Set<Token>();
  for (const pair of diff.pairs) {
    if (pair.old.id === pair.next.id || links?.get(pair.old.id) === pair.next.id) {
      const occurrence = beforeOccurrence.get(pair.old)!;
      occurrence.tokenId = pair.next.id;
      afterOccurrence.set(pair.next, occurrence);
      paired.add(pair.old);
    }
  }
  const removedTokens = new Set(diff.removed);
  for (const token of before?.tokens ?? []) {
    if (!paired.has(token) && !removedTokens.has(token)) beforeOccurrence.get(token)!.rekeyed = true;
  }
  const started = new Map<Token, Occurrence>();
  const revived = new Set<Token>();
  const ended: Lineage["ended"] = chained ? new Map(previous.ended) : new Map<string, { occ: Occurrence; by: string }>();
  for (const token of diff.added) {
    const prior = ended.get(token.id);
    ended.delete(token.id);
    if (prior && prior.occ.value === tokenValue(after!, token)) {
      prior.occ.tokenId = token.id;
      (prior.occ.revivedFrom ??= new Set()).add(prior.by);
      (prior.occ.revivedBy ??= []).push(record);
      afterOccurrence.set(token, prior.occ);
      revived.add(token);
      continue;
    }
    started.set(token, { id: "occ:" + id + ":" + token.id, tokenId: token.id, value: tokenValue(after!, token) });
    afterOccurrence.set(token, started.get(token)!);
  }
  for (const token of after?.tokens ?? []) {
    if (!afterOccurrence.has(token)) {
      afterOccurrence.set(token, { id: "base:" + stream + ":" + id + ":" + token.id, tokenId: token.id, value: tokenValue(after!, token) });
    }
  }
  // Only a word whose characters survived inside another word (a merge) can come
  // back under its ID. A deleted word that is retyped gets new IDs live.
  // A merge is a keystroke-sized edit: the word ends up inside a word with
  // another ID ("now" -> "xnow") or joined with another removed word
  // ("go now" -> "gonow"). Extending a word under its own ID ("cat" ->
  // "cats") is ordinary typing, not a merge, so the old text cannot return.
  if (diff.added.length <= 4 && diff.removed.length <= 8) {
    const removedValues = diff.removed.map(token => ({ token, value: tokenValue(before!, token) }));
    for (const { token, value } of removedValues) {
      const merged = diff.added.some(next => {
        const text = tokenValue(after!, next);
        if (!text.includes(value)) return false;
        return next.id !== token.id || removedValues.some(other => other.token !== token && text.includes(other.value));
      });
      if (merged) ended.set(token.id, { occ: beforeOccurrence.get(token)!, by: id });
    }
  }
  if (after) {
    lineages.set(key, { value: after.value, ended, byToken: new Map([...afterOccurrence].map(([token, occ]) => [token.id, occ])) });
  } else lineages.delete(key);
  return { ended: (token: Token) => beforeOccurrence.get(token)!, started, revived, before: beforeOccurrence, after: afterOccurrence };
}
interface Unit {
  id: string;
  records: ContributionRecord[];
  parts: WorkPart[];
}

interface Gap { ordinaryJoin?: true; ends: { left: GapEnd | null; right: GapEnd | null }; value: string }
/** The text between adjacent occurrences, keyed by them (`^` and `$` at the edges). */
function gapsOf(text: ContributionText, occurrenceOf: (token: Token) => Occurrence): Map<string, Gap> {
  const gaps = new Map<string, Gap>();
  let end = 0, left: GapEnd | null = null;
  const add = (right: GapEnd | null, value: string) => gaps.set((left?.occ.id ?? "^") + "|" + (right?.occ.id ?? "$"),
    { ends: { left, right }, value });
  for (const token of text.tokens) {
    const right = { occ: occurrenceOf(token), tokenId: token.id };
    add(right, text.value.slice(end, token.startOffset));
    end = token.endOffset; left = right;
  }
  add(null, text.value.slice(end));
  return gaps;
}
/** One gap per changed spacing or punctuation run whose two bounding occurrences survive the edit. */
function changedGaps(before: ContributionText | null, after: ContributionText | null,
  trace: { before: Map<Token, Occurrence>; after: Map<Token, Occurrence> }): Gap[] {
  if (!before || !after || before.value === after.value || (!before.tokens.length && after.tokens.length)) return [];
  const old = gapsOf(before, token => trace.before.get(token)!);
  const survived = new Set(trace.before.values());
  return [...gapsOf(after, token => trace.after.get(token)!)].filter(([key, gap]) => {
    const prior = old.get(key);
    if (prior) return prior.value !== gap.value;
    // Rejoining separated words can recreate an authored gap. An ordinary
    // separator created by deletion alone is not a separate text contribution.
    if (gap.value === " " || !gap.value) gap.ordinaryJoin = true;
    return (!gap.ends.left || survived.has(gap.ends.left.occ)) &&
      (!gap.ends.right || survived.has(gap.ends.right.occ));
  }).map(([, gap]) => gap);
}
/**
 * A gap is current only while both bounding words and the exact text between
 * them are in the current text. A bounding ID that is missing may be a rekey,
 * so it is unknown. A retained ID with another word, or other text between the
 * two, replaced it.
 */
function gapState(gap: Gap, current: CurrentContributionTarget | undefined, located: PartState): { state: PartState; verified: boolean } {
  const result = (state: PartState, verified = false) => ({ state, verified });
  if (current?.state === "absent") return result("overwritten");
  const text = current?.text;
  if (current?.state !== "present" || !text) return result("unknown");
  const now = tokensById(text);
  const bound = (end: GapEnd | null) => {
    if (!end) return "edge" as const;
    if (end.occ.rekeyed) return "missing" as const;
    const actual = now.get(end.tokenId);
    return actual === undefined ? "missing" as const
      : tokenValue(text, actual) === end.occ.value ? actual : "changed" as const;
  };
  const left = bound(gap.ends.left), right = bound(gap.ends.right);
  if (left === "changed" || right === "changed") return result("overwritten");
  if (left === "missing" || right === "missing") return result("unknown");
  const from = left === "edge" ? 0 : left.endOffset, to = right === "edge" ? text.value.length : right.startOffset;
  return to >= from && text.value.slice(from, to) === gap.value ? result(located, true) : result("overwritten");
}

const tokenIndexes = new WeakMap<ContributionText, Map<string, Token>>();
function tokensById(text: ContributionText): Map<string, Token> {
  let index = tokenIndexes.get(text);
  if (!index) { index = new Map(text.tokens.map(token => [token.id, token])); tokenIndexes.set(text, index); }
  return index;
}

function entityParts(record: ContributionRecord, current: CurrentContributionTarget | undefined,
  lineages: Map<string, Lineage>): WorkPart[] {
  const evidence = record.evidence;
  if (evidence.kind !== "entity") return [];
  const collection = entityLocation(evidence)?.collection ?? "unknown";
  const target = targetKey(collection, record.semanticId);
  const present = current?.state === "present";
  const location = present ? current.location : null;
  const historicalLocation = evidence.before;
  const parts: WorkPart[] = [];
  const op = operation(record);
  function add(part: string, state: PartState, interval: ContributionPart["interval"] = null, historical = false,
    occ?: Occurrence, gap?: WorkPart["gap"], verified = false) {
    parts.push({ record, target, historical, verified, op, ...occ === undefined ? {} : { occ }, ...gap === undefined ? {} : { gap },
      key: JSON.stringify(gap ? [target, "gap", gap.left?.occ.id ?? "^", gap.right?.occ.id ?? "$"] :
        occ ? [target, "occ", occ.id] : [target, part]),
      view: { semanticId: record.semanticId, collection, part, state, location: historical ? historicalLocation : state === "current" ? location : null, interval } });
  }
  const state = present && location ? "current" : current?.state === "absent" ? "overwritten" : "unknown";
  const diff = changedTokens(evidence.beforeText, evidence.afterText, evidence.rekeys);
  if (evidence.ambiguousRekeys?.length && evidence.beforeText && evidence.afterText) {
    const uncertain = new Set(evidence.ambiguousRekeys);
    const values = new Set(evidence.beforeText.tokens.filter(token => uncertain.has(token.id))
      .map(token => tokenValue(evidence.beforeText!, token)));
    diff.pairs = diff.pairs.filter(pair => !uncertain.has(pair.old.id));
    diff.removed = diff.removed.filter(token => !uncertain.has(token.id));
    diff.ambiguous ??= new Set();
    for (const token of evidence.afterText.tokens) {
      if (values.has(tokenValue(evidence.afterText, token))) diff.ambiguous.add(token);
    }
  }
  const trace = traceOccurrences(lineages, JSON.stringify([target, record.sourceCursor.stream]), record,
    evidence.beforeText, evidence.afterText, diff);
  if (record.changeKind === "removed") {
    add("entity", "removed", null, true);
    return parts;
  }
  if (record.changeKind === "added") add("entity", state);
  if (record.changeKind === "moved" || record.changeKind === "reordered" || evidence.fields.includes("order")) {
    const after = evidence.after;
    const movedAgain = location && after && (location.surface !== after.surface ||
      location.parentId !== after.parentId || location.sectionId !== after.sectionId);
    add("location", movedAgain ? "overwritten" : state);
  }

  const replacement = evidence.beforeContentId !== evidence.afterContentId &&
    evidence.beforeContentId !== null && evidence.afterContentId !== null;
  const contentState = present && evidence.afterContentId !== null
    ? current.contentId === undefined ? "unknown" : current.contentId !== evidence.afterContentId ? "overwritten" : state
    : state;
  const { removed, added } = diff;
  if (replacement) add("payload", contentState);
  let gapsDone = false, emitted = false;
  for (const field of evidence.fields) {
    if (field === "order" || (replacement && field.startsWith("payload."))) continue;
    if (field === "text" || field === "title") {
      // A text edit is its words plus every changed gap whose two bounding
      // occurrences survive it. Only when neither exists is the field itself kept.
      if (!gapsDone) {
        gapsDone = true;
        for (const gap of changedGaps(evidence.beforeText, evidence.afterText, trace)) {
          add("field:" + field, "unknown", null, false, undefined, gap.ends);
          const part = parts.at(-1)!;
          if (gap.ordinaryJoin) part.ordinaryJoin = true;
          part.finalize = () => {
            for (const end of [gap.ends.left, gap.ends.right]) if (end) end.tokenId = end.occ.tokenId;
            const found = gapState(gap, current, state);
            part.verified = found.verified;
            part.view.state = found.state;
            part.view.location = found.state === "current" ? location : null;
          };
          emitted = true;
        }
      }
      if (emitted || ((evidence.beforeText?.tokens.length || evidence.afterText?.tokens.length) && (removed.length || added.length))) continue;
      // Changed text without a provable word or gap must not inherit the
      // entity's current location (for example, a spacing edit with rekeyed IDs).
      if (record.changeKind !== "added" && evidence.beforeText && evidence.afterText &&
          evidence.beforeText.value !== evidence.afterText.value) {
        add("field:" + field, state === "overwritten" ? state : "unknown");
        continue;
      }
    }
    add("field:" + field, field.startsWith("payload.") ? contentState : state);
  }

  if (record.changeKind !== "added") {
    for (const token of removed) add("word:" + token.id, "removed",
      { startOffset: token.startOffset, endOffset: token.endOffset }, true, trace.ended(token));
  }
  const currentText = current?.text;
  const currentTokens = currentText ? tokensById(currentText) : new Map<string, Token>();
  for (const token of added) {
    if (trace.revived.has(token)) continue;
    const occ = trace.started.get(token);
    add("word:" + token.id, "unknown", null, false, occ);
    const part = parts.at(-1)!;
    // Resolved after every record is seen. The word is credited only while the
    // current text holds its active ID with the same word.
    part.finalize = () => {
      if (diff.ambiguous?.has(token) && state !== "overwritten") return;
      const candidate = currentTokens.get(occ?.tokenId ?? token.id);
      const actual = !occ?.rekeyed && candidate !== undefined && currentText != null && evidence.afterText !== null &&
        tokenValue(currentText, candidate) === tokenValue(evidence.afterText, token) ? candidate : undefined;
      const retained = candidate !== undefined;
      // A missing ID alone can mean a saved rekey, not a deletion. Only an
      // explicit absent entity, differing retained token, or later consumption
      // of this exact token proves replacement.
      part.view.state = actual !== undefined ? state
        : state === "overwritten" || (retained && present && !occ?.rekeyed) ? "overwritten" : "unknown";
      part.view.interval = actual !== undefined && location ? { startOffset: actual.startOffset, endOffset: actual.endOffset } : null;
      part.view.location = actual !== undefined && state === "current" ? location : null;
      part.verified = actual !== undefined && present;
    };
  }
  // A non-text entity edit may carry no field evidence in a legacy record.
  if (!parts.length) add("entity", "unknown");
  return parts;
}

function collectUnits(records: readonly ContributionRecord[], current: ReadonlyMap<string, CurrentContributionTarget>): Unit[] {
  const units = new Map<string, Unit>();
  const lineages = new Map<string, Lineage>();
  const addedRows = new Map<string, ContributionRecord>();
  for (const record of records) {
    if (record.changeKind === "added" && record.evidence.kind === "entity" && record.evidence.after?.collection === "row") {
      addedRows.set(JSON.stringify([operation(record), record.semanticId]), record);
    }
  }
  const folds = new Map<string, EntityEvidence>();
  for (const original of records) {
    let record = original;
    if (record.origin === "system" && record.evidence.kind === "entity" &&
        (record.evidence.rekeys?.length || record.evidence.ambiguousRekeys?.length)) {
      // Process a fold in live sequence order without counting it as an edit.
      entityParts(record, undefined, lineages);
      folds.set(JSON.stringify([record.documentBasis, record.semanticId]), record.evidence);
      continue;
    }
    if (record.origin !== "user" || !record.actorId) continue;
    if (record.sourceCursor.stream === "document" && record.evidence.kind === "entity" &&
        record.evidence.after?.collection === "row") {
      const fold = folds.get(JSON.stringify([record.sourceCursor.position, record.semanticId]));
      if (fold && JSON.stringify(fold.beforeText) === JSON.stringify(record.evidence.beforeText) &&
          JSON.stringify(fold.afterText) === JSON.stringify(record.evidence.afterText)) {
        record = { ...record, evidence: { ...record.evidence,
          ...(fold.rekeys !== undefined && { rekeys: fold.rekeys }),
          ...(fold.ambiguousRekeys !== undefined && { ambiguousRekeys: fold.ambiguousRekeys }) } };
      }
    }
    let id = recordId(record);
    let parts: WorkPart[];
    if (record.evidence.kind === "entity") {
      const at = entityLocation(record.evidence);
      const collection = at?.collection ?? "unknown";
      // One atomic move/removal is one navigation/count unit, including
      // affected peer order and descendants. A row edited while the operation
      // reorders it joins that unit, so its text edit stays in the evidence.
      // Whole added rows own their cards.
      if (record.changeKind === "moved" || record.changeKind === "reordered" ||
          record.changeKind === "modified" && record.evidence.fields.includes("order")) {
        id = operation(record) + ":move";
      }
      else if (record.changeKind === "removed") id = operation(record) + ":remove";
      else if (record.changeKind === "added") {
        let root = addedRows.get(JSON.stringify([operation(record), record.semanticId]));
        let parent = at?.parentId;
        const visited = new Set<string>();
        while (parent && !visited.has(parent)) {
          visited.add(parent);
          const row = addedRows.get(JSON.stringify([operation(record), parent]));
          if (!row || row.evidence.kind !== "entity") break;
          root = row; parent = row.evidence.after?.parentId;
        }
        if (root) id = recordId(root);
      }
      parts = entityParts(record, current.get(targetKey(collection, record.semanticId)), lineages);
    } else if (record.evidence.kind === "comment") {
      const target = targetKey("comment", record.semanticId);
      const actual = current.get(target);
      // Discussion actions are immutable events, not latest-writer fields.
      parts = [{ record, target, op: operation(record), key: recordId(record), historical: false, view: {
        semanticId: record.semanticId, collection: "comment", part: record.changeKind,
        state: actual?.state === "present" && actual.location ? "current" : actual?.state === "absent" ? "removed" : "unknown",
        location: actual?.state === "present" ? actual.location : null, interval: null,
      } }];
    } else continue;
    const unit = units.get(id) ?? { id, records: [], parts: [] };
    unit.records.push(record);
    for (const part of parts) unit.parts.push(part);
    units.set(id, unit);
  }
  for (const unit of units.values()) {
    // An ending later undone by the same word returning is not a removal.
    unit.parts = unit.parts.filter(part => !(part.historical && part.occ?.revivedFrom?.has(recordId(part.record))));
    for (const part of unit.parts) part.finalize?.();
  }
  // An ordinary join matters only if it competes with an earlier spacing
  // claim. Otherwise a deletion would also look like a new text edit.
  if (![...units.values()].some(unit => unit.parts.some(part => part.ordinaryJoin))) return [...units.values()];
  const written = new Map<string, WorkPart[]>();
  const gapKey = (part: WorkPart) => JSON.stringify([part.target, part.gap!.left?.tokenId, part.gap!.right?.tokenId]);
  for (const unit of units.values()) for (const part of unit.parts) {
    if (!part.gap || part.ordinaryJoin) continue;
    const key = gapKey(part);
    const list = written.get(key) ?? [];
    list.push(part);
    written.set(key, list);
  }
  for (const unit of units.values()) {
    unit.parts = unit.parts.filter(part => !part.ordinaryJoin ||
      written.get(gapKey(part))?.some(write => !before(part.record, write.record)));
  }
  return [...units.values()];
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(key(item));
    if (list) list.push(item); else groups.set(key(item), [item]);
  }
  return groups;
}

/** Only evidence-proven order (see `before`) makes a later writer; unordered claims stay unknown. */
function resolveLatest(units: Unit[]): void {
  // One atomic edit has no competing writer. Its finalizers already checked
  // every interval against the cutoff, so no succession indexes are needed.
  if (units.length === 1 && units[0]!.records.length === 1) return;
  const byTarget = new Map<string, WorkPart[]>();
  for (const unit of units) for (const part of unit.parts) {
    const list = byTarget.get(part.target) ?? [];
    list.push(part); byTarget.set(part.target, list);
  }
  for (const parts of byTarget.values()) {
    const latest = new Map<string, WorkPart>();
    const ordered = parts.slice().sort((a, b) => compare(a.record, b.record));
    for (const part of ordered) {
      const stream = part.record.sourceCursor.stream;
      const key = JSON.stringify([stream, part.key]);
      const prior = latest.get(key);
      if (prior && prior.record.sourceCursor.position !== part.record.sourceCursor.position && !prior.historical) {
        prior.view.state = "overwritten"; prior.view.interval = null; prior.view.location = null;
      }
      // A whole removal or replacement invalidates earlier parts, not later
      // independent edits to the newly installed entity/payload.
      if (part.view.part === "entity" && part.historical || part.view.part === "payload") {
        for (const earlier of latest.values()) {
          if (earlier.record.sourceCursor.stream !== stream || earlier.historical ||
              earlier.record.sourceCursor.position === part.record.sourceCursor.position) continue;
          if (part.view.part === "entity" || earlier.view.part.startsWith("field:payload.") || earlier.view.part === "payload") {
            earlier.view.state = "overwritten"; earlier.view.interval = null; earlier.view.location = null;
          }
        }
      }
      latest.set(key, part);
    }
    // A word is an occurrence. It is overwritten when a later occurrence of
    // the same ID is proven later, or when a saved removal of the same word
    // (a different stream) is proven later by the save's live basis. A shared
    // ID or word, wall-clock time and stream sort order prove nothing. A saved
    // insertion needs the live removal to carry a covering document basis.
    // Parts are indexed by token ID once, so a large paste is not rescanned per word.
    const inserted = parts.filter(part => !part.historical && part.occ);
    const ended = parts.filter(part => part.historical && part.occ);
    const insertedBy = groupBy(inserted, part => part.occ!.tokenId);
    const endedBy = groupBy(ended, part => part.occ!.tokenId);
    const endedOcc = new Set(ended.map(part => part.occ!));
    const overwrite = (part: WorkPart) => { part.view.state = "overwritten"; part.view.interval = null; part.view.location = null; };
    for (const part of inserted) {
      if (part.view.state === "overwritten" || part.occ!.rekeyed) continue;
      const tokenId = part.occ!.tokenId;
      // A merge that the same word later split back out of does not replace it.
      const undone = (other: WorkPart) => part.occ!.revivedBy?.some(revival =>
        operation(revival) === other.op || before(other.record, revival)) ?? false;
      if ((insertedBy.get(tokenId) ?? []).some(other => other.op !== part.op && before(part.record, other.record) && !undone(other)) ||
          !part.verified && (endedBy.get(tokenId) ?? []).some(removal => removal.occ!.value === part.occ!.value &&
            removal.record.sourceCursor.stream !== part.record.sourceCursor.stream && before(part.record, removal.record))) overwrite(part);
    }
    // A gap is also overwritten once either bounding occurrence was removed or
    // replaced. A saved removal counts across streams only when proven later and
    // only while the current text does not verify the word is still there.
    for (const part of parts) {
      if (!part.gap || part.view.state === "overwritten") continue;
      const gone = (end: GapEnd | null) => end !== null && (endedOcc.has(end.occ) ||
        !part.verified && (endedBy.get(end.tokenId) ?? []).some(removal => removal.occ!.value === end.occ.value &&
          removal.record.sourceCursor.stream !== part.record.sourceCursor.stream && before(part.record, removal.record)));
      if (gone(part.gap.left) || gone(part.gap.right)) overwrite(part);
    }
    // Two streams name the same gap by the same bounding IDs and words, though
    // their occurrence IDs differ. A write that a save's live basis proves later
    // supersedes the earlier one, whoever wrote it. Competing writers by different
    // people whose order is not proven are all unknown: the current text cannot
    // say which one made it.
    const gapWrites = groupBy(parts.filter(part => part.gap), part => JSON.stringify(
      [part.gap!.left && [part.gap!.left.tokenId, part.gap!.left.occ.value], part.gap!.right && [part.gap!.right.tokenId, part.gap!.right.occ.value]]));
    for (const writes of gapWrites.values()) {
      for (const part of writes) {
        if (part.view.state !== "overwritten" && writes.some(other => other.op !== part.op &&
            other.record.sourceCursor.stream !== part.record.sourceCursor.stream && before(part.record, other.record))) overwrite(part);
      }
      for (const part of writes) {
        if (part.view.state !== "current" || !writes.some(other => other.op !== part.op && other.view.state !== "overwritten" &&
            other.record.actorId !== part.record.actorId &&
            !before(other.record, part.record) && !before(part.record, other.record))) continue;
        part.view.state = "unknown"; part.view.interval = null; part.view.location = null;
      }
    }
    // Unordered claims on one ID are not settled by stream order or time.
    for (const part of inserted) {
      if (part.view.state !== "current" && part.view.state !== "unknown") continue;
      const competing = (insertedBy.get(part.occ!.tokenId) ?? []).some(other => other !== part && other.view.state !== "overwritten" &&
        other.record.actorId !== part.record.actorId && other.op !== part.op &&
        !before(other.record, part.record) && !before(part.record, other.record));
      if (competing) { part.view.state = "unknown"; part.view.interval = null; part.view.location = null; }
    }
    // Unordered live and document claims on one key. If the current
    // view does not distinguish competing claims, report unknown, not an
    // invented last writer from wall-clock or stream sort order.
    const claims = new Map<string, WorkPart[]>();
    for (const part of latest.values()) {
      if (part.historical || part.view.state !== "current") continue;
      const list = claims.get(part.key) ?? [];
      list.push(part); claims.set(part.key, list);
    }
    for (const list of claims.values()) {
      if (new Set(list.map(part => part.record.actorId)).size <= 1) continue;
      for (const part of list) { part.view.state = "unknown"; part.view.interval = null; part.view.location = null; }
    }
  }
}

/**
 * Where each removed script row stood, among the rows there now. Every record holds the row it
 * followed at that moment, which may itself have left since. Putting rows back in reverse order,
 * last to leave first, finds each one's neighbor in place again.
 */
function placeFormerRows(units: readonly Unit[], records: Iterable<ContributionRecord>,
  current: ReadonlyMap<string, CurrentContributionTarget>): void {
  const left: { record: ContributionRecord; previous: string | null; index: number }[] = [];
  for (const record of records) {
    if (record.evidence.kind !== "entity" || record.evidence.beforePrevious === undefined) continue;
    left.push({ record, previous: record.evidence.beforePrevious, index: record.evidence.before?.index ?? 0 });
  }
  if (!left.length) return;
  // Rows that left in one step go back top to bottom, each after the one before it.
  left.sort((a, b) => streamOrder[b.record.sourceCursor.stream] - streamOrder[a.record.sourceCursor.stream] ||
    b.record.sourceCursor.position - a.record.sourceCursor.position || a.index - b.index);
  const gone = new Set(left.map(({ record }) => record.semanticId).filter(id => {
    const now = current.get(targetKey("row", id));
    return !(now?.state === "present" && now.location?.surface === "script" && now.location.parentId === null);
  }));
  const groups = new Map<string | null, ContributionRecord[]>();
  const group = (after: string | null) => {
    const found = groups.get(after) ?? [];
    groups.set(after, found);
    return found;
  };
  let waiting = left;
  while (waiting.length) {
    const later: typeof left = [];
    for (const item of waiting) {
      if (item.previous === null || !gone.has(item.previous)) { group(item.previous).unshift(item.record); continue; }
      const home = [...groups.values()].find(list => list.some(record => record.semanticId === item.previous));
      if (home) home.splice(home.findIndex(record => record.semanticId === item.previous) + 1, 0, item.record);
      else later.push(item);
    }
    // Evidence too incomplete to place the rest: they keep only the index they had.
    if (later.length === waiting.length) break;
    waiting = later;
  }
  const places = new Map<ContributionRecord, NonNullable<ContributionPart["former"]>>();
  for (const [after, list] of groups) list.forEach((record, order) => places.set(record, { after, order }));
  for (const unit of units) for (const part of unit.parts) {
    const former = part.view.part === "entity" && part.view.state === "removed" ? places.get(part.record) : undefined;
    if (former) part.view.former = former;
  }
}

/** Whether this record took away exactly what the part put there: its word, its field, or the whole item. */
function undoes(record: ContributionRecord, part: WorkPart): boolean {
  if (record.evidence.kind !== "entity" || !before(part.record, record)) return false;
  if (record.changeKind === "removed") return true;
  if (part.occ) {
    const { beforeText, afterText, rekeys } = record.evidence;
    const holds = (text: ContributionText | null) => {
      const token = text ? tokensById(text).get(part.occ!.tokenId) : undefined;
      return token !== undefined && tokenValue(text!, token) === part.occ!.value;
    };
    return holds(beforeText) && !holds(afterText) && !rekeys?.some(([id]) => id === part.occ!.tokenId);
  }
  return part.view.part.startsWith("field:payload.") || part.view.part === "payload" ?
    record.evidence.fields.includes(part.view.part === "payload" ? "payload.payloadId" : part.view.part.slice(6)) : false;
}

/**
 * Consume all pages of the reader's frozen, authorized window before applying
 * presentation filters. Neither actor nor Show removed changes the boundary
 * or the global pending count. No permissions, I/O or review writes here.
 */
export function projectContributions(request: ContributionProjectionRequest): ContributionProjection {
  const first = request.pages[0];
  if (!first) throw new Error("Contribution projection requires a captured page.");
  const final = request.pages.at(-1)!;
  const seen = new Map<string, ContributionRecord>();
  for (const page of request.pages) {
    if (page.boundaryToken !== first.boundaryToken ||
        page.cutoff.liveSequence !== first.cutoff.liveSequence ||
        page.cutoff.documentRevision !== first.cutoff.documentRevision || page.cutoff.commentRevision !== first.cutoff.commentRevision) {
      throw new Error("Contribution pages have different boundaries.");
    }
    for (const record of page.records) {
      if (record.sourceCursor.position > position(first.cutoff, record.sourceCursor.stream)) throw new Error("Contribution outside boundary.");
      const key = recordId(record);
      const previous = seen.get(key);
      if (previous && JSON.stringify(previous) !== JSON.stringify(record)) throw new Error("Conflicting contribution facts.");
      seen.set(key, record);
    }
  }
  const from = request.window.from === undefined ? -Infinity : Date.parse(request.window.from);
  const to = request.window.to === undefined ? Infinity : Date.parse(request.window.to);
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new Error("Invalid contribution date window.");
  const limit = request.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Invalid contribution projection limit.");
  const current = new Map<string, CurrentContributionTarget>();
  for (const target of request.current) {
    const key = targetKey(target.collection, target.semanticId);
    if (current.has(key)) throw new Error("Duplicate current contribution target.");
    current.set(key, target);
  }
  const units = collectUnits([...seen.values()].sort(compare), current);
  resolveLatest(units);
  placeFormerRows(units, seen.values(), current);
  const pending = (record: ContributionRecord) => record.actorId !== request.selfActorId &&
    record.sourceCursor.position > position(request.reviewed, record.sourceCursor.stream);
  const inRange = (record: ContributionRecord) => {
    const time = Date.parse(record.occurredAt);
    return (request.window.includeSelf || record.actorId !== request.selfActorId) &&
      (!request.window.after || record.sourceCursor.position > position(request.window.after, record.sourceCursor.stream)) &&
      time >= from && time <= to;
  };
  const pendingUnits = units.filter(unit => unit.records.some(pending));
  const rangeUnits = units.filter(unit => unit.records.some(inRange));
  const counts = new Map<string, number>();
  for (const unit of rangeUnits) {
    const actor = unit.records[0]!.actorId!;
    // Keep actors with only overwritten evidence, but count surviving units once.
    const survives = unit.parts.some(part => part.view.state !== "overwritten");
    counts.set(actor, (counts.get(actor) ?? 0) + (survives ? 1 : 0));
  }
  const contributors = [...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([actorId, count]) => ({ actorId, count, displayName: request.displayNames?.[actorId] ?? actorId }));
  const selected = rangeUnits.filter(unit => !request.actorId || unit.records[0]!.actorId === request.actorId);
  const summary = (unit: Unit, text: string): Summary => ({
    referenceId: unit.id, actorId: unit.records[0]!.actorId!, text, records: unit.records,
  });
  const removedUnits = new Set(request.showRemoved
    ? selected.filter(unit => unit.parts.some(part => part.view.state === "removed")) : []);
  const overwrittenUnits = new Set(pendingUnits.filter(unit => (!request.actorId || unit.records[0]!.actorId === request.actorId) &&
    unit.parts.some(part => part.view.state === "overwritten")));

  const ownEdits = groupBy([...seen.values()].filter(record => record.actorId === request.selfActorId && record.evidence.kind === "entity"),
    record => targetKey(record.evidence.kind === "entity" ? entityLocation(record.evidence)?.collection ?? "unknown" : "unknown", record.semanticId));
  const refs = new Map<Unit, ProjectedContributionReference>();
  for (const unit of selected) {
    const surviving = unit.parts.filter(({ view }) =>
      view.state !== "overwritten" && (request.showRemoved || view.state !== "removed"));
    if (!surviving.length) continue;
    // Navigate using a surviving fact, preferring located current parts and
    // then rows within that set. Keep the original unit ID and all its facts.
    const located = surviving.filter(({ view }) => view.state === "current" && view.location !== null);
    const candidates = located.length ? located : surviving;
    const representative = candidates.find(({ view }) => view.collection === "row") ?? candidates[0]!;
    const record = representative.record;
    const target = current.get(representative.target);
    const resolvedSurface = record.targetKind !== "comment" && representative.view.state === "current"
      ? representative.view.location?.surface : undefined;
    const parts = surviving.map(part => part.view);
    refs.set(unit, { ...record, targetKind: resolvedSurface ?? record.targetKind, referenceId: unit.id, parts, records: unit.records,
      removed: parts.every(part => part.state === "removed"), label: target?.label ?? record.changeKind });
  }
  // One continuation pages references and both summaries together, in stable
  // unit order, so no list can exceed the limit or repeat on every page.
  const members = units.filter(unit => refs.has(unit) || removedUnits.has(unit) || overwrittenUnits.has(unit));
  const offset = request.afterReferenceId === undefined ? 0 : members.findIndex(unit => unit.id === request.afterReferenceId) + 1;
  if (request.afterReferenceId !== undefined && offset === 0) throw new Error("Unknown contribution continuation.");
  const page = members.slice(offset, offset + limit);
  const visibleReferences = page.flatMap(unit => refs.get(unit) ?? []);
  const removedSummaries = page.filter(unit => removedUnits.has(unit)).map(unit => summary(unit, "Removed contribution"));
  const overwrittenSummaries = page.filter(unit => overwrittenUnits.has(unit))
    .map(unit => ({ ...summary(unit, "A later change replaced an unreviewed contribution."), replacedBySelf: unit.parts.some(part =>
      !part.historical && part.view.state === "overwritten" && (ownEdits.get(part.target) ?? []).some(record => undoes(record, part))) }));
  const uncertain = [...seen.values()].some(record => record.origin === "unknown" ||
    record.origin === "user" && record.actorId === null) ||
    units.some(unit => unit.parts.some(part => part.view.state === "unknown"));
  const coverage = final.coverage === "complete" && (final.nextPageToken !== null || uncertain) ? "partial" : final.coverage;
  return { selfActorId: request.selfActorId, boundaryToken: first.boundaryToken, cutoff: first.cutoff,
    coverage, gaps: final.gaps, pendingCount: pendingUnits.length, rangeCount: rangeUnits.length,
    contributors, visibleReferences, removedSummaries, overwrittenSummaries,
    nextReferenceId: offset + limit < members.length ? page.at(-1)!.id : null };
}
