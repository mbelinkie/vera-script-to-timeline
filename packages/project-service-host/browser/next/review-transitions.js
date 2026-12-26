// Picture transitions in the Resolve reviews (#138 inbound, #128 outbound): the accepted #137 addendum, T1 to T8.
// A transition belongs to the divider between two rows, never to a row. A divider that did not exist before starts as
// a cut and inherits nothing. The script page draws no transition for a reader, so the label here is S18's.
// Nothing here can edit one. No page is needed until `drawDividers`, so the rest can be tested on its own.
import { z20Blocks } from "./z20-model.js";

export const UNKNOWN = "Unknown transition · settings not readable";
export const PICTURE_ONLY = "Picture only · narration timing unchanged";
const REPLACING = "Replacing a transition in Resolve is not proved yet.";
const BESIDE = "Changing a row next to a transition is not proved yet.";
const WONT_FIT = "The requested transition is too long for the adjacent clips or available handles. Shorten it or choose Cut.";
const STAYS = "Resolve stays unchanged — blocked. Difference stays outstanding.";
const OPENING = "VERA can't tell whether this opening fade can be rebuilt.";
const ALIGNED = { left: "ends at cut", center: "centered", right: "starts at cut" };
// The effects VERA has verified in Resolve, with the settings each one has.
const EFFECTS = { "Cross Dissolve": [], "Edge Wipe": ["angle"] };
const NO_ACCEPT = ["Keep current script", "Defer"];

const refuse = why => { throw new Error(why + " is not built yet"); };
const boundaryOf = (from, to) => `${from ?? ""}|${to}`;
const whole = value => Number.isSafeInteger(value) && value > 0;

// Every place a transition can be: before the first row, and between each two neighbors.
function dividers(document) {
  const rows = document.activeDraft.blocks.filter(block => block.type !== "section").map(block => block.id);
  return new Map(rows.map((to, index) => [boundaryOf(rows[index - 1], to), { from: rows[index - 1] ?? null, to }]));
}

const unknown = same => ({ label: UNKNOWN, parts: [UNKNOWN], same: "unknown " + same, known: false });

// One saved transition in words. A setting this doesn't know is never dropped or guessed at.
function describe({ fromRowId, effect, settings }) {
  const { durationFrames: frames, durationSeconds: seconds, alignment = fromRowId ? "center" : "right", angle, ...rest } = settings ?? {};
  const length = whole(frames) && seconds === undefined ? frames + " f"
    : frames === undefined && whole(seconds?.numerator) && whole(seconds.denominator) ? seconds.numerator / seconds.denominator + " s" : null;
  const extra = Object.hasOwn(EFFECTS, effect) ? EFFECTS[effect] : null;
  if (!extra || !length || !Object.hasOwn(ALIGNED, alignment) || Object.keys(rest).length || extra.includes("angle") !== Number.isFinite(angle)) {
    return unknown(JSON.stringify([effect, Object.entries(settings ?? {}).sort(([a], [b]) => a < b ? -1 : 1)]));
  }
  // A fade from black can only start at the cut, so S18 gives it no alignment.
  const parts = [fromRowId ? effect : "Fade in from black", length, ...(fromRowId ? [ALIGNED[alignment]] : []), ...(angle === undefined ? [] : [`Angle ${angle}°`])];
  return { label: parts.join(" · "), parts, same: JSON.stringify([effect, length, alignment, angle ?? null]), known: true, effect, frames, alignment };
}

// The transitions one side plays, by divider. `unreadable` lists dividers where Resolve has one VERA can't read:
// a saved script can't hold that, so the review backend has to say.
export function transitionsOf(document, unreadable = []) {
  const places = dividers(document), found = new Map(), rows = new Set([...places.values()].map(place => place.to));
  for (const pair of document.rowTransitions ?? []) {
    // One waiting for review, or on rows in the Stash, plays nowhere.
    if (pair.state !== "active" || pair.effect === "cut" || !(rows.has(pair.fromRowId) || rows.has(pair.toRowId))) continue;
    const boundary = boundaryOf(pair.fromRowId, pair.toRowId);
    if (!places.has(boundary)) refuse("A transition that isn't between two neighboring rows");
    if (found.has(boundary)) refuse("More than one transition between the same two rows");
    found.set(boundary, describe(pair));
  }
  for (const boundary of unreadable) {
    if (!places.has(boundary)) refuse("A transition that isn't between two neighboring rows");
    found.set(boundary, unknown("in Resolve"));
  }
  return found;
}

// What changed at the dividers. `change` is new, changed, removed (its two rows still meet), parted (they no longer do)
// or cut (a divider that took the place of a parted one). A transition that stayed the same is not a change.
export function transitionMarks(older, newer, unreadable = {}) {
  const was = transitionsOf(older, unreadable.older), is = transitionsOf(newer, unreadable.newer);
  const before = dividers(older), after = dividers(newer);
  const marks = [];
  const mark = (change, boundary, place, values) => marks.push({ kind: "transition", change, boundary, ...place, rowIds: [place.from, place.to].filter(Boolean), ...values });
  for (const [boundary, old] of was) {
    if (after.has(boundary)) continue;
    mark("parted", boundary, before.get(boundary), { before: old, after: null });
  }
  const parted = marks.length > 0;
  for (const [boundary, place] of after) {
    const old = was.get(boundary) ?? null, now = is.get(boundary) ?? null;
    if (old?.same === now?.same) {
      if (!now && parted && !before.has(boundary)) mark("cut", boundary, place, { before: null, after: null });
    } else mark(!now ? "removed" : old ? "changed" : "new", boundary, place, { before: old, after: now });
  }
  return marks;
}

const text = value => value?.label ?? "Cut";
// How many frames of each clip the transition plays past its cut.
const needs = ({ frames, alignment }) => ({ incoming: { left: frames, center: frames / 2, right: 0 }[alignment], outgoing: { left: 0, center: frames / 2, right: frames }[alignment] });

// S18's own words when the backend says how many frames each clip has to spare; otherwise the build's.
function wontFit({ from, to, after }, spare, document) {
  if (!spare || !after?.known || !after.frames || !from) return WONT_FIT;
  const clip = (id, last) => { const row = document.activeDraft.blocks.find(block => block.id === id);
    const slots = row?.primaryVisualSequence?.slots.filter(slot => slot.kind === "content");
    const name = (slots ? slots.at(last ? -1 : 0)?.payload : row?.payload)?.displayName;
    return name ? `“${name}”` : last ? "the outgoing clip" : "the incoming clip"; };
  const need = needs(after), short = [];
  const say = (side, id, where) => { if (spare[side] < need[side]) short.push(`${need[side]} frames of ${clip(id, side === "outgoing")} ${where}. Only ${spare[side]} are available.`); };
  say("incoming", to, "before its first frame");
  say("outgoing", from, "after its last frame");
  if (!short.length) return WONT_FIT;
  return `${after.frames} frames don’t fit here. A ${after.frames}-frame ${after.effect}, ${ALIGNED[after.alignment]}, needs ${short.join(" It needs ")} Shorten it or choose Cut on the script page.`;
}

// What the panel says about the transitions in one change, and what can't be chosen because of them.
// `sides` comes from reviewSides. Anything the change already says for itself is kept.
export function transitionWording(direction, change, sides) {
  if (change.plain) return change;
  const inbound = direction === "inbound", mine = sides[inbound ? "RESOLVE" : "SCRIPT"].marks.filter(mark => mark.kind === "transition");
  const theirs = change.base ? sides[inbound ? "SCRIPT" : "RESOLVE"].marks.filter(mark => mark.kind === "transition") : [];
  if (!mine.length && !theirs.length) return change;
  const says = list => list.filter(mark => mark.change !== "cut").map(mark => mark.change === "parted"
    ? `${text(mark.before)} belonged to the old divider. The new divider starts as a cut.` : `${text(mark.before)} → ${text(mark.after)}`);
  const named = (list, side) => says(list).map(line => theirs.length ? `${side}: ${line}` : line);
  const result = { ...change, lines: [...(change.lines ?? []), ...named(mine, inbound ? "Resolve" : "Script"), ...named(theirs, inbound ? "Script" : "Resolve")] };
  // The change says more than its transition when it marks anything else.
  const only = [...mine, ...theirs].length === Object.values(sides).flatMap(side => side.marks).length && mine.length === 1 ? mine[0] : null;
  const parted = mine.some(mark => mark.change === "parted");

  if (inbound) {
    const unread = mine.map(mark => !mark.after ? null : !mark.after.known || mark.after.effect !== "Cross Dissolve" || mark.after.frames % 2 ? UNKNOWN : mark.from ? null : OPENING).filter(Boolean);
    const both = mine.some(mark => theirs.some(other => other.boundary === mark.boundary));
    const choices = change.choices ?? (unread.length ? NO_ACCEPT : null);
    if (choices) result.choices = choices.filter(choice => !(unread.length && !NO_ACCEPT.includes(choice)) && !(both && choice === "Combine both changes"));
    else if (both) result.choices = null;
    // A reason the divider's own label doesn't already give.
    for (const reason of new Set(unread)) if (!result.lines.some(line => line.includes(reason))) result.lines.push(reason === UNKNOWN ? "VERA can’t read every setting of this transition." : reason);
    result.lines.push(PICTURE_ONLY);
    const outcomes = {};
    if (only && !parted) {
      const kept = only.before ? text(only.before) : "its cut";
      if (!unread.length) outcomes["Accept Resolve"] = only.after ? `Script records ${text(only.after)}.` : "Script records a cut.";
      outcomes["Keep current script"] = `Script keeps ${kept}. ` + (unread.length ? `${only.after.known ? "This" : "The unknown"} transition stays in Resolve.`
        : only.change === "new" ? "Resolve is queued to remove this transition." : only.change === "removed" ? "Resolve is queued to restore it."
          : "Resolve can’t be corrected yet: replacing a transition there is not proved.");
    } else if (parted) outcomes["Keep current script"] = "Script keeps its rows and this transition. Resolve can’t be corrected yet: changing a row next to a transition is not proved.";
    result.outcomes = { ...outcomes, ...(change.accept ? { "Accept Resolve": change.accept } : {}), ...change.outcomes };
    if (!result.choices) delete result.choices;
    return result;
  }

  result.lines.push(PICTURE_ONLY);
  if (only && !parted && !change.plan) result.plan = `Planned for v${(change.version ?? 3) + 1}: ${only.after ? "add " + text(only.after) : "change this divider to a cut"}. Verification is still required.`;
  if (change.blocked) return result;
  const facts = change.transitions?.wontFit ?? {};
  const reasons = mine.map(mark => mark.before?.known === false || mark.after?.known === false ? UNKNOWN
    : mark.after && Object.hasOwn(facts, mark.boundary) ? wontFit(mark, facts[mark.boundary], sides.SCRIPT.document)
      : mark.change === "parted" ? BESIDE : mark.change === "changed" ? REPLACING : null).filter(Boolean);
  if (reasons.length) result.blocked = { reason: [...new Set(reasons)].join(" "), after: STAYS };
  return result;
}

// The labels, drawn between the rows of one side. `side` comes from reviewSides, and `oldPlace` is the sealed copy of
// rows that moved or were removed, with its box on the page.
export function drawDividers({ el, root, side, wontFit: tooLong = {}, oldPlace, undo }) {
  const bands = [...root.children].filter(node => node.hasAttribute("data-z20-block") && !node.hasAttribute("data-review-folded"));
  const band = id => bands.find(node => node.getAttribute("data-z20-block") === id);
  const marks = side.marks.filter(mark => mark.kind === "transition"), marked = new Map(marks.map(mark => [mark.boundary, mark]));
  const documents = side.older ? [side.older, side.document] : [side.document];
  const names = new Map(documents.flatMap(z20Blocks).map(block => [block.id, block.name ?? block.title]));
  const strips = new Map();
  const add = (chip, target, where, flow) => {
    let strip = strips.get(target);
    if (!strip) {
      strip = el("div", "divider", "", flow ? { "data-review-flow": "" } : {});
      strips.set(target, strip);
      target[where](strip);
      undo.push(() => strip.remove());
    }
    strip.append(chip);
  };
  const chip = (change, { from, to }, value, before = null, long = false) => {
    const node = el("span", "transition", "", { "data-review-transition": change });
    if (change !== "same" && change !== "cut") node.setAttribute("data-review-mark", "transition-" + change);
    node.append(el("span", "spoken", from ? `Between ${names.get(from)} and ${names.get(to)}: ` : `Before ${names.get(to)}: `));
    if (long) node.setAttribute("data-review-long", "");
    const parts = !value ? ["Cut"] : long ? [`${value.effect} · ${value.parts[1]} doesn’t fit`] : value.parts;
    const label = el("span", "transition-label", value?.known ? long ? "⚠ " : "⧉ " : "");
    // A changed transition boxes only the values that changed, neighbors together.
    let box = null;
    parts.forEach((part, index) => {
      const boxed = change === "changed" && !(before.known && value.known && before.parts.includes(part));
      if (index) (boxed && box ? box : label).append(" · ");
      if (!boxed) { box = null; label.append(part); }
      else if (box) box.append(part);
      else label.append(box = el("span", "transition-value", part));
    });
    node.append(label);
    if (change === "new") node.append(el("span", "transition-tag", "New"));
    if (change === "removed") node.append(el("span", "transition-tag", "Removed"));
    return node;
  };
  // Rows with a header of their own keep it right above them.
  const above = node => node.previousElementSibling?.hasAttribute("data-review-new-place") ? node.previousElementSibling : node;

  // Old dividers first, so a removed transition comes before the cut that replaced it.
  for (const mark of marks) {
    if (mark.change !== "parted") continue;
    const gone = chip("removed", mark, mark.before), old = id => oldPlace?.rows.querySelector(`[data-z20-block="${id}"]`);
    if (old(mark.to) && old(mark.from)) add(gone, old(mark.to), "before", true);
    else if (old(mark.to)) add(gone, oldPlace.box, "before", true);
    else if (band(mark.to)) add(gone, above(band(mark.to)), "before", true);
    else if (band(mark.from)) add(gone, band(mark.from), "after", true);
    else throw new Error("Review mark target missing or repeated: transition");
  }
  for (const [boundary, place] of dividers(side.document)) {
    const mark = marked.get(boundary), value = side.transitions.get(boundary), target = band(place.to);
    if (!mark && !value && !side.cuts.has(boundary)) continue;
    if (!target || (place.from && !band(place.from))) {
      if (mark && mark.change !== "cut") throw new Error("Review mark target missing or repeated: transition");
      continue; // Half of it is outside what this review shows.
    }
    const at = above(target), flow = !!side.structure && (!value || !!mark || at !== target); // Beside a header or an old place.
    if (mark?.change === "removed") add(chip("removed", place, mark.before), at, "before", flow);
    if (!value) add(chip("cut", place, null), at, "before", flow);
    else add(chip(mark?.change ?? "same", place, value, mark?.before, Object.hasOwn(tooLong, boundary) && value.known), at, "before", flow);
  }
}
