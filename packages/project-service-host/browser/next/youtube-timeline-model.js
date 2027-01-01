// All times are explicit source-clock seconds; never derive them from text.
const finite = Number.isFinite;
const id = value => typeof value === "string" && value.trim().length > 0;
const span = value => !!value && finite(value.startSeconds) && finite(value.endSeconds) &&
  value.startSeconds < value.endSeconds;
const contained = (inner, outer) => span(inner) &&
  inner.startSeconds >= outer.startSeconds && inner.endSeconds <= outer.endSeconds;

export const overlaps = (a, b) =>
  a.startSeconds < b.endSeconds && a.endSeconds > b.startSeconds;

function validItems(items, footage, isWord = false, allowEmpty = false) {
  if (!Array.isArray(items)) return false;
  const ids = new Set();
  for (const item of items) {
    const empty = allowEmpty && item?.status === "inactive" &&
      finite(item.startSeconds) && item.startSeconds === item.endSeconds &&
      item.startSeconds >= footage.startSeconds && item.endSeconds <= footage.endSeconds;
    if ((!contained(item, footage) && !empty) || !id(item.id) || ids.has(item.id) ||
        (!isWord && item.status !== undefined && !["active", "clipped", "inactive"].includes(item.status)) ||
        (isWord ? !id(item.text) : item.label !== undefined && !id(item.label))) return false;
    ids.add(item.id);
  }
  return true;
}

// Keep retained spans intact across trims; malformed evidence fails closed.
export function validateTimeline(input) {
  const { clock, footage, use, words, holds, highlights = [] } = input ?? {};
  if (!span(footage) || footage.startSeconds < 0 || !contained(use, footage) ||
      !validItems(words, footage, true) || !validItems(holds, footage) ||
      !validItems(highlights, footage, false, true)) return null;
  // The resolver may report clipped even when the displayed finite span
  // is wholly inside use (e.g. fade support extends beyond the logged cut).
  // But an inactive nonempty span cannot overlap use, and vice versa.
  for (const item of [...holds, ...highlights]) {
    if (item.status !== undefined &&
        (item.status === "inactive") === (span(item) && overlaps(item, use))) return null;
  }
  let previousEnd = footage.startSeconds;
  for (const word of words) {
    if (word.startSeconds < previousEnd ||
        (word.onsetSeconds !== undefined && (!finite(word.onsetSeconds) ||
          word.onsetSeconds > word.startSeconds ||
          (previousEnd !== footage.startSeconds && word.onsetSeconds !== word.startSeconds)))) return null;
    previousEnd = word.endSeconds;
  }
  if (clock !== "narration" && words.length && previousEnd !== footage.endSeconds) return null;
  for (const item of highlights) {
    if (item.edges === undefined) continue;
    const start = words.findIndex(word => word.id === item.edges?.startWordId);
    const end = item.edges?.endWordId === null ? null : words.findIndex(word => word.id === item.edges?.endWordId);
    if (start < 0 || (end !== null && end < start) ||
        words.some(word => word.onsetSeconds === undefined)) return null;
  }
  // Camera holds must not overlap; highlights intentionally may.
  const ordered = [...holds].sort((a, b) => a.startSeconds - b.startSeconds);
  for (let i = 1; i < ordered.length; i++) {
    if (overlaps(ordered[i - 1], ordered[i])) return null;
  }
  return { ...(clock === "narration" && { clock }), footage, use, words, holds, highlights };
}

// The parent supplies observed clock state and explicit permission, not a
// simulated playhead. No clock is represented by null, never by a fake zero.
export function validateTimelineState(input) {
  const model = validateTimeline(input);
  if (!model || !input || !(input.sourceTimeSeconds === null || finite(input.sourceTimeSeconds)) ||
      typeof input.playing !== "boolean" || typeof input.clockAvailable !== "boolean" ||
      (input.clockAvailable && input.sourceTimeSeconds === null) ||
      (input.playing && !input.clockAvailable)) return null;
  const selected = input.selected ?? null;
  const pairs = input.pairs ?? [];
  const ordered = [...model.holds].sort((a, b) => a.startSeconds - b.startSeconds);
  const starts = new Map(model.words.map((word, i) => [word.startSeconds, i]));
  const ends = new Map(model.words.map((word, i) => [word.endSeconds, i]));
  if (!Array.isArray(pairs) || pairs.some((p,i) => !p ||
      p.from !== ordered[i]?.id || p.to !== ordered[i+1]?.id ||
      !Number.isSafeInteger(p.gap) || p.gap < 0 ||
      p.gap !== starts.get(ordered[i+1]?.startSeconds) - ends.get(ordered[i]?.endSeconds) - 1 ||
      p.canMove !== (p.gap > 0) ||
      !["ease", "linear", "cut"].includes(p.effective) || (!p.canMove && p.effective !== "cut")) ||
      (input.pairs !== undefined && pairs.length !== Math.max(0, ordered.length-1))) return null;
  if (selected !== null && (selected.kind === "transition"
    ? !pairs.some(p => p.from === selected.from && p.to === selected.to)
    : !id(selected.id) || !["camera", "highlight"].includes(selected.kind))) return null;
  return {
    ...model,
    sourceTimeSeconds: input.sourceTimeSeconds,
    playing: input.playing,
    clockAvailable: input.clockAvailable,
    editable: input.editable === true,
    selected, pairs,
  };
}

export function clampSource(use, sourceSeconds) {
  if (!span(use) || !finite(sourceSeconds)) return null;
  return Math.max(use.startSeconds, Math.min(use.endSeconds, sourceSeconds));
}

export function wordAt(words, sourceSeconds, use) {
  if (!finite(sourceSeconds) || sourceSeconds < use.startSeconds ||
      sourceSeconds >= use.endSeconds) return null;
  let lo = 0, hi = words.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (words[mid].startSeconds <= sourceSeconds) lo = mid + 1;
    else hi = mid;
  }
  const word = words[lo - 1];
  return word && sourceSeconds < word.endSeconds ? word : null;
}

export function wordAction(model, wordId, kind, editable) {
  if (!model || editable !== true || !["camera", "highlight"].includes(kind)) return false;
  const word = model.words.find(w => w.id === wordId);
  if (!word || word.startSeconds < model.use.startSeconds ||
      word.startSeconds >= model.use.endSeconds) return false;
  // Highlight anchors use the acoustic onset, not the clipped logged hold.
  if (kind === "highlight") return (word.onsetSeconds ?? word.startSeconds) >= model.use.startSeconds;
  // A new hold uses the entire original word, even if Out clips it.
  return !model.holds.some(hold => overlaps(hold, word));
}

export function wordSeek(model, wordId) {
  const word = model?.words.find(w => w.id === wordId);
  return word && overlaps(word, model.use) ? Math.max(word.startSeconds, model.use.startSeconds) : null;
}

export function stepWord(model, sourceSeconds, direction) {
  if (!model || !finite(sourceSeconds) || ![-1, 1].includes(direction)) return null;
  const { use, words } = model;
  const starts = words.filter(w => overlaps(w, use)).map(w => Math.max(w.startSeconds, use.startSeconds));
  if (!starts.length) return null;
  const t = clampSource(use, sourceSeconds);
  if (direction > 0) return starts.find(s => s > t) ?? starts[starts.length - 1];
  const active = wordAt(words, t, use);
  const boundary = active ? Math.max(active.startSeconds, use.startSeconds) : t;
  for (let i = starts.length - 1; i >= 0; i--) {
    if (starts[i] < boundary) return starts[i];
  }
  // In leading silence, backward stepping must not move forward.
  return Math.min(t, starts[0]);
}

export function playbackRange(model, sourceSeconds) {
  if (!model || !finite(sourceSeconds) || !model.words.some(w => overlaps(w, model.use))) return null;
  const { use, words } = model;
  const endSeconds = Math.min(use.endSeconds, words[words.length - 1].endSeconds);
  return {
    startSeconds: sourceSeconds >= endSeconds ? use.startSeconds : Math.max(use.startSeconds, sourceSeconds),
    endSeconds,
  };
}

export function timeDisplay(use, sourceSeconds) {
  const t = clampSource(use, sourceSeconds);
  if (t === null) return null;
  return { elapsed: (t - use.startSeconds).toFixed(1),
    duration: (use.endSeconds - use.startSeconds).toFixed(1), source: t.toFixed(1) };
}

// All tracks share this strictly increasing map. The renderer supplies
// measured word widths (including spacing); real silence gets positive width.
export function buildGeometry(model, widthForWord, gapWidth = 16) {
  if (!model || typeof widthForWord !== "function" || !finite(gapWidth) || gapWidth <= 0) return null;
  const pieces = [];
  let t = model.footage.startSeconds, x = 0;
  function append(end, width) {
    if (end <= t || !finite(width) || width <= 0 || !finite(x + width) || x + width <= x) return false;
    pieces.push({ t0: t, t1: end, x0: x, x1: x + width });
    t = end;
    x += width;
    return true;
  }
  for (const word of model.words) {
    if (word.startSeconds > t && !append(word.startSeconds, gapWidth)) return null;
    if (!append(word.endSeconds, widthForWord(word))) return null;
  }
  if (t < model.footage.endSeconds && !append(model.footage.endSeconds, gapWidth)) return null;
  return { pieces, width: x };
}

function map(geometry, value, from0, from1, to0, to1) {
  const pieces = geometry?.pieces;
  if (!pieces?.length || !finite(value)) return null;
  const first = pieces[0], last = pieces[pieces.length - 1];
  if (value <= first[from0]) return first[to0];
  if (value >= last[from1]) return last[to1];
  let lo = 0, hi = pieces.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (value >= pieces[mid][from1]) lo = mid + 1;
    else hi = mid;
  }
  const piece = pieces[lo];
  return piece[to0] + (value - piece[from0]) / (piece[from1] - piece[from0]) *
    (piece[to1] - piece[to0]);
}

export const timeToX = (geometry, time) => map(geometry, time, "t0", "t1", "x0", "x1");
export const xToTime = (geometry, x) => map(geometry, x, "x0", "x1", "t0", "t1");

// Resolve against the full source word order, never visible text or a clipped
// fade-support bar. The final word remains finite until its right edge is passed.
export function edgeTarget(model, geometry, edge, x) {
  if (!model?.words.length || !geometry || !finite(x) ||
      !["start", "end"].includes(edge) || model.words.some(w => !finite(w.onsetSeconds))) return null;
  if (edge === "end" && x > geometry.width) return { wordId: null };
  let best = null, distance = Infinity;
  for (const word of model.words) {
    const at = timeToX(geometry, word.onsetSeconds);
    if (at === null) return null;
    const next = Math.abs(x - at);
    if (next < distance) { best = word.id; distance = next; }
  }
  return best === null ? null : { wordId: best };
}

export function edgePosition(model, geometry, target) {
  if (target === null) return geometry ? geometry.width + 12 : null;
  const word = model?.words.find(w => w.id === target);
  return word ? timeToX(geometry, word.onsetSeconds) : null;
}

// The resolver knows real support (including through-end and fades beyond the
// logged cut). Standalone consumers without status use their finite spans.
// Keep excluded entries at their original location.
export function layoutLane(items, use) {
  const ends = [];
  return items.map(item => {
    const status = item.status ?? (!overlaps(item, use) ? "inactive" :
      item.startSeconds < use.startSeconds || item.endSeconds > use.endSeconds ? "clipped" : "active");
    const inactive = status === "inactive";
    return { item, status,
      startSeconds: inactive ? item.startSeconds : Math.max(item.startSeconds, use.startSeconds),
      endSeconds: inactive ? item.endSeconds : Math.min(item.endSeconds, use.endSeconds) };
  }).sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds)
    .map(span => {
      // A zero-support highlight gets a point marker, not an invented interval.
      let row = ends.findIndex(end => end.time < span.startSeconds ||
        (end.time === span.startSeconds && !end.point));
      if (row === -1) row = ends.length;
      ends[row] = { time: span.endSeconds, point: span.startSeconds === span.endSeconds };
      return { ...span, row };
    });
}

// Paint only: preserve the authored item, status, gap and word eligibility.
// The camera holds the outermost blocks inside the trim through to its edges,
// as evaluateYouTubeCamera does, even when a trim leaves out the outer frames.
// An edge painted away from its saved word has no handle.
export function cameraDisplayLane(holds, use) {
  const ordered = [...holds].sort((a,b) => a.startSeconds-b.startSeconds);
  const first = ordered[0]?.id, last = ordered.at(-1)?.id;
  const lane = layoutLane(holds, use);
  const visible = lane.filter(span => span.status !== "inactive");
  return lane.map(span => {
    const startSeconds = span === visible[0] ? use.startSeconds : span.startSeconds;
    const endSeconds = span === visible.at(-1) ? use.endSeconds : span.endSeconds;
    return { ...span, startSeconds, endSeconds,
      startEditable: span.item.id !== first && startSeconds === span.startSeconds,
      endEditable: span.item.id !== last && endSeconds === span.endSeconds };
  });
}

// An observed playing session emits at most one stop. Invalid snapshots do not
// reset the latch; only a confirmed paused state permits a new session.
export function endStopTransition(latched, state) {
  if (!state) return { latched, pause: false };
  if (!state.playing) return { latched: false, pause: false };
  const range = state.clockAvailable && playbackRange(state, state.sourceTimeSeconds);
  const pause = !latched && !!range && state.sourceTimeSeconds >= range.endSeconds;
  return { latched: latched || pause, pause };
}

// Find the closest real source-word edge, including words outside the trim.
export function nearestWordEdge(words, geometry, x, edge) {
  if (!finite(x) || !["start", "end"].includes(edge) || !geometry || !words.length) return null;
  let best = 0, distance = Infinity;
  for (let i = 0; i < words.length; i++) {
    const boundary = timeToX(geometry, words[i][edge + "Seconds"]);
    const d = Math.abs(boundary - x);
    if (d < distance) { best = i; distance = d; }
  }
  return best;
}

// Hit the painted block, not the authored anchor. Reserve the center even
// on narrow/point blocks; selected wins at a shared boundary, then nearest.
export function blockEdgeHit(entries, x, y, selectedId) {
  return entries.filter(e => {
    if (y < e.top || y >= e.top + 22) return false;
    const inward = Math.min(8, (e.right - e.left) / 3);
    return e.edge === "start" ? x >= e.left - 4 && x < e.left + inward
      : x > e.right - inward && x <= e.right + 4;
  }).sort((a,b) => Number(b.id === selectedId) - Number(a.id === selectedId) ||
    Math.abs(x-a.x) - Math.abs(x-b.x))[0] ?? null;
}

// The painted right edge is the end of fade support. Convert every candidate
// through the time map, not a constant pixel offset across nonuniform words.
export function highlightSupportTarget(model, geometry, edge, x, fadeOut) {
  if (edge !== "end") return edgeTarget(model, geometry, edge, x);
  if (!model?.words.length || !geometry || !finite(x) || !finite(fadeOut) ||
      fadeOut < 0 || model.words.some(w => !finite(w.onsetSeconds))) return null;
  if (x > geometry.width) return { wordId: null };
  let best = null, distance = Infinity;
  for (const word of model.words) {
    const at = timeToX(geometry, Math.min(model.footage.endSeconds, word.onsetSeconds + fadeOut));
    if (at === null) return null;
    const d = Math.abs(x-at);
    if (d <= distance) { best = word.id; distance = d; }
  }
  return best === null ? null : { wordId: best };
}
