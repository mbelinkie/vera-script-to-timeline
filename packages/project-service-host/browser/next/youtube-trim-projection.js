import { compareTrim } from "./youtube-trim-impact.js";

// Nothing authored means a trim has nothing to exclude, whether or not words are timed.
const defaultMove = saved => saved.frames.length === 0 && saved.groups.length === 0 &&
  !saved.narration?.frames.length && !saved.narration?.groups.length;
const ints = (...xs) => xs.every(Number.isSafeInteger);
const span = r => r && Number.isFinite(r.startSeconds) && Number.isFinite(r.endSeconds) &&
  r.startSeconds >= 0 && r.startSeconds < r.endSeconds;
const validInterval = r => r && ints(r.min, r.max, r.start, r.end) &&
  r.min >= 0 && r.min <= r.start && r.start < r.end && r.end <= r.max;
const sameInterval = (a, b) => validInterval(a) && validInterval(b) &&
  ["min", "max", "start", "end"].every(k => a[k] === b[k]);
const sameSpan = (a, b) => span(a) && span(b) &&
  a.startSeconds === b.startSeconds && a.endSeconds === b.endSeconds;

function rational(t) {
  if (!t || !ints(t.numerator, t.denominator) || t.denominator <= 0) throw new RangeError("Invalid clock");
  return [BigInt(t.numerator), BigInt(t.denominator)];
}
const sub = ([a, b], [c, d]) => [a * d - c * b, b * d];
const equal = ([a, b], [c, d]) => a * d === c * b;
function seconds([n, d]) {
  // Reduce before conversion, exactly as presentationTimeBase does on the host.
  let a = n < 0n ? -n : n, b = d;
  while (b !== 0n) [a, b] = [b, a % b];
  n /= a; d /= a;
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (n < -limit || n > limit || d > limit) throw new RangeError("Clock overflow");
  return Number(n) / Number(d);
}

export function proposedInterval(saved, command) {
  if (!validInterval(saved) || !["range", "reset"].includes(command?.edge)) return null;
  const result = { min: saved.min, max: saved.max,
    start: command.edge === "reset" ? saved.min : command.startFrame,
    end: command.edge === "reset" ? saved.max : command.endFrame };
  return validInterval(result) ? result : null;
}

// Derive the original absolute player clock from exact saved rational evidence,
// not from rounded seconds, word spacing, or elapsed time since In.
export function proposedUse(base, saved, proposed, footage) {
  try {
    if (!validInterval(saved) || !validInterval(proposed) || !span(footage) ||
        saved.min !== proposed.min || saved.max !== proposed.max) return null;
    const start = rational(base.playerRange.start), end = rational(base.playerRange.end);
    const duration = rational(base.duration);
    if (duration[0] <= 0n || !equal(sub(end, start), duration)) return null;
    const [n, den] = start, [dn, dd] = duration;
    const count = BigInt(saved.end - saved.start);
    const toTime = frame => seconds([
      n * dd * count + (BigInt(frame) - BigInt(saved.start)) * dn * den,
      den * dd * count,
    ]);
    if (toTime(saved.min) !== footage.startSeconds || toTime(saved.max) !== footage.endSeconds) return null;
    const use = { startSeconds: toTime(proposed.start), endSeconds: toTime(proposed.end) };
    return span(use) && use.startSeconds >= footage.startSeconds && use.endSeconds <= footage.endSeconds ? use : null;
  } catch { return null; }
}

// The evaluator's positive half-open intersection, with the additional UI
// clipped side. Infinity is authored through-end support, not a finite Out.
export function normalizedSupport(start, end, use) {
  const a = Math.max(start, use.startSeconds), b = Math.min(end, use.endSeconds);
  if (a >= b) return { status: "inactive" };
  const inClip = a > start, outClip = Number.isFinite(end) && b < end;
  return inClip || outClip
    ? { status: "clipped", side: inClip && outClip ? "both" : inClip ? "in" : "out", visibleSeconds: b - a }
    : { status: "active", visibleSeconds: b - a };
}

// A visible gap is not sufficient: both authored holds need positive support.
export function transitionTrimStatus(from, to, use) {
  return normalizedSupport(from.startSeconds, from.endSeconds, use).status === "inactive" ||
    normalizedSupport(to.startSeconds, to.endSeconds, use).status === "inactive" ? "inactive" : "active";
}

export function trimItems(input, use) {
  if (!span(use)) throw new RangeError("Invalid use");
  const ordered = [...input.frames].sort((a, b) => a.hold.startSeconds - b.hold.startSeconds);
  const frames = ordered.map(f => ({ kind: "frame", id: f.id,
    ...normalizedSupport(f.hold.startSeconds, f.hold.endSeconds, use) }));
  // Each original neighboring boundary survives only with both endpoints.
  // Cuts and touching holds are boundaries too; never bridge a removed hold.
  const transitions = ordered.slice(1).map((f, i) => ({ kind: "transition",
    id: [ordered[i].id, f.id],
    status: transitionTrimStatus(ordered[i].hold, f.hold, use) }));
  const groups = input.groups.map(g => {
    // Keep in parity with DEFAULT_FADE_SECONDS and support in #1512's evaluator.
    const end = g.offSeconds === undefined ? Infinity :
      g.offSeconds === g.onSeconds ? g.onSeconds : g.offSeconds + (g.fadeOutSeconds ?? 0.3);
    return { kind: "highlight", id: g.id, ...normalizedSupport(g.onSeconds, end, use) };
  });
  return [...frames, ...transitions, ...groups];
}

// Only an exact saved projection is a usable snapshot. The caller still
// verifies its document head/owner via matchesPresentationProjection.
export function trimSnapshot(projection, saved = projection?.trimRange) {
  try {
    if (projection?.narrationClock || projection?.timing?.status !== "word" || projection.resolution?.status !== "ready" ||
        !sameInterval(saved, projection.trimRange) || !projection.trimRange.mediaReferenceId) return null;
    const { input, frames, groups } = projection.resolution;
    const footage = projection.timeline?.footage;
    const base = projection.timing.sourceBasis;
    const use = proposedUse(base, saved, saved, footage);
    if (!sameSpan(use, input.use) || !sameSpan(use, projection.timeline.use)) return null;
    const items = trimItems(input, use);
    for (const [kind, expected] of [["frame", frames], ["highlight", groups]]) {
      const actual = items.filter(x => x.kind === kind);
      if (actual.length !== expected.length || !expected.every(x =>
        actual.some(y => y.id === x.id && y.status === x.status))) return null;
    }
    compareTrim(items, items); // validate distinct identities and state shape
    return items;
  } catch { return null; }
}

export function previewTrim(projection, saved, command) {
  if (!projection) return null;
  if (!projection.saved?.enabled) return compareTrim([], [], false);
  // A default page has nothing to exclude, but the range must still be the saved one.
  if (defaultMove(projection.saved)) {
    return sameInterval(saved, projection.trimRange) && proposedInterval(saved, command) ? compareTrim([], []) : null;
  }
  const prior = trimSnapshot(projection, saved);
  const candidate = proposedInterval(saved, command);
  if (!prior || !candidate) return null;
  const use = proposedUse(projection.timing.sourceBasis, saved, candidate, projection.timeline.footage);
  if (!use) return null;
  try { return compareTrim(prior, trimItems(projection.resolution.input, use)); }
  catch { return null; }
}

// JSON wire objects may have different key insertion order across reads.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const ownerKeys = ["projectId", "documentId", "rowId", "payloadId", "placementId",
  "researchProjectId", "clipId", "clipVersion"];

// Compare independently acknowledged reads, not a predicted result against
// itself. The receipt's exact head and epoch are checked by the caller.
export function compareTrimProjections(before, after) {
  try {
    if (!before || !after || !ownerKeys.every(k => before.identity[k] != null &&
        before.identity[k] === after.identity[k]) || !same(before.saved, after.saved)) return null;
    if (!before.saved?.enabled) return compareTrim([], [], false);
    if (defaultMove(before.saved)) {
      const from = before.trimRange, to = after.trimRange;
      return from?.mediaReferenceId && from.mediaReferenceId === to?.mediaReferenceId &&
        from.min === to.min && from.max === to.max ? compareTrim([], []) : null;
    }
    const prior = trimSnapshot(before), next = trimSnapshot(after);
    if (!prior || !next || before.trimRange.mediaReferenceId !== after.trimRange.mediaReferenceId ||
        before.trimRange.min !== after.trimRange.min || before.trimRange.max !== after.trimRange.max ||
        !sameSpan(before.timeline.footage, after.timeline.footage)) return null;
    const a = before.timing.sourceBasis, b = after.timing.sourceBasis;
    const { use: oldUse, ...oldInput } = before.resolution.input;
    const { use: newUse, ...newInput } = after.resolution.input;
    if (!same(oldInput, newInput) || !same(a.track, b.track) ||
        before.timing.sourceTrackRole !== after.timing.sourceTrackRole ||
        !same(a.holds.map(({ visibleElapsed, ...hold }) => hold),
          b.holds.map(({ visibleElapsed, ...hold }) => hold)) ||
        !sameSpan(proposedUse(a, before.trimRange, after.trimRange, before.timeline.footage), newUse)) return null;
    return compareTrim(prior, next);
  } catch { return null; }
}
