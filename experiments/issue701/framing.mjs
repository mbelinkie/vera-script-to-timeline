// Synthetic experiment only. Seconds, page pixels, [centerX, centerY, visible width].
// Cue windows include every nonzero fade tail. Boxes are [left, top, right, bottom].
const ratio = 16 / 9;
const hold = 0.25;
const eps = 1e-7;
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const same = (a, b) => a.every((x, i) => x === b[i]);
const bounds = ([x, y, w]) => [x - w / 2, y - w / ratio / 2, x + w / 2, y + w / ratio / 2];
const covers = (crop, [l, t, r, b]) => {
  const [x, y, u, v] = bounds(crop);
  return x <= l + eps && y <= t + eps && u >= r - eps && v >= b - eps;
};

export function sample({ keys }, time) {
  const i = keys.findIndex((k) => k.time >= time);
  if (i < 0) return keys.at(-1).crop;
  if (!i) return keys[0].crop;
  const a = keys[i - 1],
    b = keys[i];
  const t = (time - a.time) / (b.time - a.time);
  return mix(a.crop, b.crop, t * t * (3 - 2 * t));
}

function fit({ width, height }, cues, wide = false) {
  const l = Math.min(...cues.map((c) => c.box[0]));
  const t = Math.min(...cues.map((c) => c.box[1]));
  const r = Math.max(...cues.map((c) => c.box[2]));
  const b = Math.max(...cues.map((c) => c.box[3]));
  const w = Math.max(wide ? Math.min(width, height * ratio) : 0, r - l, (b - t) * ratio);
  const h = w / ratio;
  return [
    w > width ? width / 2 : clamp((l + r) / 2, w / 2, width - w / 2),
    h > height ? height / 2 : clamp((t + b) / 2, h / 2, height - h / 2),
    w,
  ];
}

// Smoothstep peaks at 1.5 D/T and 6 D/T². Reserve half a hold on
// each side of internal knots, and a full hold at the placement ends.
function edge(prev, crop, start, end, page) {
  const from = prev.crop;
  const distance = Math.hypot(...crop.map((x, i) => x - from[i])) / page.width;
  const duration = Math.max(1.5 * distance, Math.sqrt(3 * distance));
  const first = Math.max(hold, start + hold / 2);
  const last = Math.min(page.duration - hold, end - hold / 2);
  if (distance && duration > last - first) return null;
  // Widen as late as possible, tighten as early as possible.
  const launch = crop[2] > from[2] ? last - duration : first;
  const keys = distance
    ? [
        { time: launch, crop: from },
        { time: launch + duration, crop },
      ]
    : [];
  const before = distance ? launch - start + duration / 2 : 0;
  const area = (before * from[2] + (end - start - before) * crop[2]) / page.width;
  return { prev, crop, keys, cost: prev.cost + area + (distance ? 0.08 + distance * 0.1 : 0) };
}

function search(page, cues, edits, times, candidates) {
  const layers = times.map((time) => {
    const visible = cues.filter((c) => c.start <= time && time <= c.end);
    return candidates.filter((crop) => visible.every((c) => covers(crop, c.box)));
  });
  let earlier = [];
  let states = layers[0].map((crop) => ({ cost: 0, miss: 0, crop, keys: [{ time: 0, crop }] }));
  for (let i = 1; i < times.length; i++) {
    const end = times[i],
      middle = times[i - 1];
    // Never jump a visibility change or a requested key.
    const skip =
      i > 1 &&
      !cues.some((c) => c.start === middle || c.end === middle) &&
      !edits.some((e) => e.time === middle);
    const sources = [[states, middle]];
    if (skip) sources.push([earlier, times[i - 2]]);
    earlier = states;
    const requested = edits.filter((e) => e.time === end);
    const empty = !cues.some((c) => c.start < end && middle < c.end);
    states = layers[i].flatMap((crop) => {
      let best;
      for (const [layer, start] of sources)
        for (const prev of layer) {
          const next = edge(prev, crop, start, end, page);
          if (!next) continue;
          if (empty) next.cost = prev.cost + (same(crop, prev.crop) ? 0 : 0.1);
          next.miss = prev.miss + requested.filter((e) => !same(crop, e.crop)).length;
          if (!best || compare(next, best) < 0) best = next;
        }
      return best ? [best] : [];
    });
  }
  return states.sort(compare)[0];
}
function compare(a, b) {
  return a.miss - b.miss || a.cost - b.cost;
}

export function solve(page, cues, overrides, previous) {
  overrides ??= previous?.overrides ?? [];
  const { width, height, duration } = page;
  const revision = JSON.stringify([page, cues]);
  const review = !!previous && previous.revision !== revision;
  if (!cues.length)
    return {
      mode: "centered-zoom",
      revision,
      overrides,
      review: review || !!overrides.length,
      conflicts: overrides,
    };
  if (![width, height, duration].every((x) => Number.isFinite(x) && x > 0))
    throw new RangeError("Invalid page");
  for (const { id, group, box, start, end } of cues) {
    const [l, t, r, b] = box;
    if (
      !id ||
      !group ||
      box.length !== 4 ||
      ![...box, start, end].every(Number.isFinite) ||
      !(
        0 <= l &&
        l < r &&
        r <= width &&
        0 <= t &&
        t < b &&
        b <= height &&
        0 <= start &&
        start < end &&
        end <= duration
      )
    )
      throw new RangeError("Invalid cue");
  }
  const inside = (crop) =>
    bounds(crop)[0] >= -eps &&
    bounds(crop)[2] <= width + eps &&
    bounds(crop)[1] >= -eps &&
    bounds(crop)[3] <= height + eps;
  const edits = overrides.flatMap((edit) => {
    const found = cues.filter((c) => c.id === edit.id && c.group === edit.group);
    const { crop } = edit;
    if (
      found.length !== 1 ||
      !Array.isArray(crop) ||
      crop.length !== 3 ||
      !crop.every(Number.isFinite) ||
      crop[2] <= 0 ||
      !inside(crop)
    )
      return [];
    return [{ edit, crop, time: (found[0].start + found[0].end) / 2 }];
  });
  const events = [...new Set([0, duration, ...cues.flatMap((c) => [c.start, c.end])])].sort(
    (a, b) => a - b,
  );
  const times = [
    ...new Set([
      ...events,
      ...edits.map((e) => e.time),
      ...events
        .slice(1)
        .flatMap((end, i) =>
          cues.some((c) => c.start < end && c.end > events[i]) ? [(events[i] + end) / 2] : [],
        ),
    ]),
  ].sort((a, b) => a - b);
  const all = fit(page, cues, true);
  const options = [all, fit(page, cues), ...edits.map((e) => e.crop)];
  let geometry = false;
  let overlap = 0;
  for (const time of times) {
    const active = cues.filter((c) => c.start <= time && c.end >= time);
    if (!active.length) continue;
    const tight = fit(page, active);
    if (active.length > 1 && active.some((c) => fit(page, [c])[2] + eps < tight[2]))
      overlap = Math.max(overlap, tight[2]);
    if (!inside(tight)) geometry = true;
    options.push(tight, fit(page, active, true));
    for (const fraction of [0.25, 0.5, 0.75]) options.push(mix(tight, all, fraction));
  }
  const candidates = [...new Map(options.map((c) => [String(c), c])).values()];
  let best = search(page, cues, edits, times, candidates.filter(inside));
  const padded = !best;
  const warnings = [];
  if (!best) {
    // Holding the widest in-page crop is always a valid path, so only
    // geometry (content wider than any in-page 16:9 crop) reaches here.
    warnings.push(
      geometry
        ? "Visible content exceeds the page’s 16:9 crop. Coverage requires padding."
        : "No in-page 16:9 crop covers the visible groups. Preview uses padding.",
    );
    best = search(page, cues, edits, times, candidates);
  }
  // No move can fit between two endpoint holds. Preserve compatible
  // overrides, otherwise show maximum context for changing regions.
  const rushed =
    duration <= 2 * hold &&
    cues.some((c) => !same(c.box, cues[0].box) && (c.start !== cues[0].start || c.end !== cues[0].end));
  if (rushed && best.miss === edits.length) {
    best = { keys: [{ time: 0, crop: all }], crop: all };
  }
  const parts = [];
  for (let state = best; state; state = state.prev) parts.push(state.keys);
  const keys = [...parts.reverse().flat(), { time: duration, crop: best.crop }];
  const conflicts = overrides.filter(
    (edit) =>
      !edits.some(
        (e) =>
          e.edit === edit && sample({ keys }, e.time).every((x, i) => Math.abs(x - edit.crop[i]) < eps),
      ),
  );
  if (conflicts.length) warnings.push("Review manual crops that could not be retained.");
  // Only warn when overlapping groups force the whole page width: narrower
  // shared views are normal and stay readable.
  if (overlap >= width - eps)
    warnings.push(
      "Overlapping groups need the full page width (" + Math.ceil(overlap) + " px) while both are visible.",
    );
  const limited = cues.find((c) => {
    const mid = (c.start + c.end) / 2;
    const shared = fit(
      page,
      cues.filter((other) => other.start <= mid && mid <= other.end),
    );
    return sample({ keys }, mid)[2] > shared[2] + eps;
  });
  if (rushed) {
    warnings.push("Too little time for a 0.25 s hold before and after movement.");
  } else if (limited) {
    warnings.push(
      (overrides.length > conflicts.length
        ? "Manual framing"
        : "Motion budget (1 page width/s, 2 widths/s² and 0.25 s holds)") +
        " keeps a wider view for " +
        limited.group +
        ".",
    );
  }
  return {
    mode: "follow",
    overrides,
    revision,
    review: review || !!conflicts.length,
    keys,
    padded,
    warnings,
    conflicts,
  };
}

// Synthetic fade edges, relative to placement start. Each group starts dark.
// Reject ambiguous overlapping instructions for the same group.
export function follow(page, regions, events, overrides, previous) {
  const cues = [],
    bright = new Map(),
    available = new Map();
  let last = 0;
  for (const event of events) {
    const { id, group, direction, time, fade } = event;
    if (
      !id ||
      !Object.hasOwn(regions, group) ||
      ![time, fade].every(Number.isFinite) ||
      time < last ||
      time >= page.duration ||
      fade < 0 ||
      time < (available.get(group) ?? 0)
    )
      throw new RangeError("Invalid or unordered fade");
    last = time;
    available.set(group, time + fade);
    if (direction === "in" && !bright.has(group)) {
      const cue = { id, group, start: time, end: page.duration, box: regions[group] };
      bright.set(group, cue);
      cues.push(cue);
    } else if (direction === "out" && bright.has(group)) {
      bright.get(group).end = Math.min(page.duration, time + fade);
      bright.delete(group);
    } else throw new RangeError("Ambiguous fade direction");
  }
  return solve({ ...page, events }, cues, overrides, previous);
}
