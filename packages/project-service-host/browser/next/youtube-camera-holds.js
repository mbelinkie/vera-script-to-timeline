// Transient inclusive source-word positions, never trim-relative or persisted.
const choices = new Set(["ease", "linear", "cut"]);

function orderedFrames(frames, count) {
  const ids = new Set();
  for (const frame of frames) {
    if (typeof frame.id !== "string" || !frame.id.trim() || ids.has(frame.id) ||
        !Number.isSafeInteger(frame.start) || !Number.isSafeInteger(frame.end) ||
        frame.start < 0 || frame.end < frame.start || frame.end >= count ||
        !choices.has(frame.outgoing)) {
      throw new RangeError("Invalid camera hold");
    }
    ids.add(frame.id);
  }
  const ordered = [...frames].sort((a, b) => a.start - b.start);
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].start <= ordered[i - 1].end) {
      throw new RangeError("Overlapping camera holds");
    }
  }
  return ordered;
}

function validateCount(count) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError("Invalid source word count");
  }
}

// Always supply the full authored sequence, including holds outside the trim.
export function layout(frames) {
  const ordered = orderedFrames(frames, Infinity);
  return {
    ranks: ordered.map((frame, i) => ({ id: frame.id, rank: i + 1 })),
    pairs: ordered.slice(1).map((next, i) => {
      const previous = ordered[i];
      const gap = next.start - previous.end - 1;
      return {
        from: previous.id, to: next.id, gap, canMove: gap > 0,
        effective: gap === 0 ? "cut" : previous.outgoing,
      };
    }),
  };
}

// Internal calculation after ordering and validating the full source sequence.
function edgeBounds(previous, current, next, count) {
  return {
    start: [previous ? previous.end + 1 : 0, current.end],
    end: [current.start, next ? next.start - 1 : count - 1],
  };
}

export function bounds(previous, current, next, count) {
  validateCount(count);
  const neighbors = [previous, current, next].filter(frame => frame != null);
  const ordered = orderedFrames(neighbors, count);
  if (ordered.some((frame, i) => frame !== neighbors[i])) {
    throw new RangeError("Camera hold neighbors are out of order");
  }
  return edgeBounds(previous, current, next, count);
}

// The caller maps the returned positions to actual word IDs. Null means no
// edit (including a stale selected ID); nothing is mutated or persisted here.
export function snap(frames, id, edge, position, count, options) {
  validateCount(count);
  if ((edge !== "start" && edge !== "end") || !Number.isSafeInteger(position)) {
    throw new RangeError("Invalid camera hold edge proposal");
  }
  const ordered = orderedFrames(frames, count);
  const index = ordered.findIndex(frame => frame.id === id);
  if (index < 0) return null;
  const current = ordered[index];
  // Explicit last-start edits can advance the saved end minimally.
  if (options?.extendLastStart === true && edge === "start" && index > 0 && index === ordered.length - 1) {
    const start = Math.max(ordered[index - 1].end + 1, Math.min(count - 1, position));
    return start === current.start ? null : { ...current, start, end: Math.max(current.end, start) };
  }
  const [min, max] = edgeBounds(ordered[index - 1], current, ordered[index + 1], count)[edge];
  const snapped = Math.max(min, Math.min(max, position));
  if (snapped === current[edge]) return null;
  return { id: current.id, start: current.start, end: current.end, outgoing: current.outgoing, [edge]: snapped };
}
