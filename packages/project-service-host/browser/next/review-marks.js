// The review layer's change marks (#138 inbound, #128 outbound), drawn over the
// live script rows. Nothing here draws a row: every card, bracket and connector
// belongs to the script page, so a change there shows up in the review too.
// Marks attach to the rows' saved identities (slot and token ids), never to positions.
import { compactReturns, projectReturnCards } from "./z35-data.js";
import { isFootage, visualOrdinals } from "./z20-card-order.js";
import { fullCameraCards } from "./z30-on-camera-data.js";
import { wordElement } from "./narration-region.js";
import { bracketEndpoints } from "./z22-data.js";
import { savedMusicBrackets } from "./z23-music-model.js";
import { transitionMarks, transitionsOf } from "./review-transitions.js";

const content = row => (row?.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content");

// A full-frame cutaway that only the newer side has, inside a visual that carries on after it
// (C09). Every other added visual is an ordinary new card (rowMarks).
export function cutawayMarks(older, newer, onlyRowId = null) {
  const before = new Map(older.activeDraft.blocks.map(row => [row.id, row]));
  return newer.activeDraft.blocks.flatMap(row => {
    const old = before.get(row.id);
    if (row.type !== "narration" || !old || (onlyRowId !== null && row.id !== onlyRowId)) return [];
    const known = new Set(content(old).filter(slot => isFootage(slot.payload)).map(slot => slot.id));
    const spoken = row.tokens.filter(token => token.spoken !== false);
    const { cards } = projectReturnCards(row, newer.activeDraft.blocks);
    const ordinals = visualOrdinals(row, newer);
    return content(row).filter(slot => slot.relation?.kind === "cutaway" && !content(old).some(other => other.id === slot.id) &&
      known.has(slot.relation.parentSlotId) && ordinals.has(slot.relation.parentSlotId)).flatMap(slot => {
      const index = cards.findIndex(card => card.slotId === slot.id);
      const parent = slot.relation.parentSlotId;
      if (index < 1 || cards[index - 1].slotId !== parent || cards[index + 1]?.slotId !== parent) return [];
      return [{ rowId: row.id, slotId: slot.id, parentId: parent, parentOrdinal: ordinals.get(parent),
        pauseTokenId: spoken[cards[index].startTokenIndex - 1].id,
        resumeTokenId: spoken[cards[index + 1].startTokenIndex].id }];
    });
  });
}

const one = (root, selector) => {
  const found = root.querySelectorAll(selector);
  if (found.length !== 1) throw new Error("Review mark target missing or repeated: " + selector);
  return found[0];
};

// Overlay brackets are drawn with the connectors, after everything else, so their marks are
// mounted in a second pass (`overlays: true`). They add no space, so no line of words moves.
export function mountOverlayMarks(root, marks) {
  return mountMarks(root, marks, { overlays: true });
}

export function mountMarks(root, marks, { overlays = false } = {}) {
  const document = root.ownerDocument;
  const undo = [];
  const mark = (node, value) => {
    node.setAttribute("data-review-mark", value);
    undo.push(() => node.removeAttribute("data-review-mark"));
  };
  const tag = (node, text = "New") => {
    const label = document.createElement("span");
    label.className = "review-new";
    label.textContent = text;
    node.append(label);
    undo.push(() => label.remove());
  };
  const edge = (glyph, name) => {
    const node = document.createElement("span");
    node.className = "review-edge";
    node.setAttribute("data-review-mark", "edge");
    node.setAttribute("data-review-glyph", glyph);
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", name);
    undo.push(() => node.remove());
    return node;
  };
  const rename = (node, prefix) => {
    const label = node.getAttribute("aria-label");
    node.setAttribute("aria-label", prefix + label);
    undo.push(() => node.setAttribute("aria-label", label));
  };
  const dispose = () => { while (undo.length) undo.pop()(); };
  try {
    for (const item of marks) {
      if (item.kind === "transition") continue; // Drawn between the rows, by review-transitions.
      if (item.kind === "music") {
        if (!overlays) mountMusic(root, item, { mark, tag, undo });
        continue;
      }
      if (item.kind === "section") {
        if (overlays || item.change === "removed") continue; // Its old place is drawn by review-rows.
        const title = one(root, `[data-z20-block="${item.id}"] h2 > span`);
        mark(title, "section");
        if (item.change === "moved") tag(title.parentElement, "Moved here");
        continue;
      }
      const block = one(root, `[data-z20-block="${item.rowId}"]`);
      if (overlays) {
        for (const { slotId, side } of item.overlayEdges ?? []) {
          mark(one(block, `[data-z34-cap="${slotId}"][data-overlay-cap="${side === "start" ? "open" : "close"}"]`),
            item.kind === "gone" ? "gone-overlay-edge" : "overlay-edge");
        }
        continue;
      }
      const time = slotId => one(block, `[data-z31-placement="${slotId}"] [data-df-node="0.1.1.1"]`);
      const cap = (slotId, side, value = "edge") => {
        const node = one(block, `[data-z22-slot="${slotId}"][data-z22-cap="${side}"]`);
        mark(node, value);
        // The Viewer page leaves a cutaway's opening bracket blank. A review must show where
        // the picture starts, so the glyph comes back from the bracket's own number.
        const glyph = node.getAttribute("data-z22-glyph");
        if (!glyph) {
          node.setAttribute("data-z22-glyph", "⟦" + node.getAttribute("data-z22-ordinal"));
          undo.push(() => node.setAttribute("data-z22-glyph", glyph ?? ""));
        }
      };
      const strip = slotId => one(block, `[data-z35-return][data-z35-slot="${slotId}"]`).children[1];
      if (item.kind === "gone") {
        for (const { slotId, change, transparent } of item.cards) {
          const card = one(block, `[data-next-card-slot="${slotId}"][data-slot]`);
          mark(card, transparent ? "gone-clear-card" : "gone-card");
          card.setAttribute("data-review-gone", change);
          undo.push(() => card.removeAttribute("data-review-gone"));
          tag(card, change === "changed" ? "Changed" : "Removed");
          rename(card, (change === "changed" ? "Changed" : "Removed") + " since this checkpoint. ");
        }
        for (const { slotId, side } of item.edges) cap(slotId, side, "gone-edge");
        for (const slotId of item.retimed) mark(time(slotId), "gone-time");
        for (const slotId of item.returns) mark(strip(slotId), "gone-chip");
        for (const slotId of item.frames) mark(one(block, `[data-z30-card^="${slotId}:"] [data-r32framing]`), "gone-frame");
        const { removed, changed } = item.words;
        if (!removed.length && !changed.length) continue;
        const prose = one(block, "[data-prose]");
        for (const run of removed) boxWords(prose, run, run, undo, { className: "review-gone-words", mark: "gone-words" });
        for (const run of changed) boxWords(prose, run, run, undo, { className: "review-changed-words", mark: "changed-words" });
        continue;
      }
      if (item.kind === "boundary") {
        for (const { slotId, side } of item.edges) cap(slotId, side);
        for (const slotId of item.retimed) mark(time(slotId), "time");
        for (const slotId of item.returns ?? []) mark(strip(slotId), "chip");
        continue;
      }
      if (item.kind === "frame") {
        mark(one(block, `[data-z30-card^="${item.slotId}:"] [data-r32framing]`), "frame");
        continue;
      }
      if (item.kind === "words") {
        mountWords(one(block, "[data-prose]"), item, undo);
        continue;
      }
      if (item.kind === "removed-cards") continue; // Drawn by review-rows, from the older script.
      const card = one(block, `[data-next-card-slot="${item.slotId}"][data-slot]`);
      mark(card, item.transparent ? "clear-card" : "card");
      tag(card);
      rename(card, "New. ");
      if (item.kind === "card") {
        for (const side of item.edges) cap(item.slotId, side);
        if (item.timed) mark(time(item.slotId), "time");
        continue;
      }
      const chip = strip(item.parentId);
      mark(chip, "chip");
      tag(chip);
      for (const side of ["start", "end"]) cap(item.slotId, side);
      // The first visual now plays for less time before the cutaway.
      mark(time(item.parentId), "time");
      // The script page draws one bracket pair around the first visual's whole span. These
      // two review-only edges show where it pauses and resumes around the new cutaway.
      const prose = one(block, "[data-prose]");
      const pause = wordElement(prose, item.pauseTokenId, undo);
      const resume = wordElement(prose, item.resumeTokenId, undo);
      if (!pause || !resume) throw new Error("Review mark word missing");
      const starts = one(block, `[data-z22-slot="${item.slotId}"][data-z22-cap="start"]`);
      starts.before(edge(item.parentOrdinal + "⟧", `Footage ${item.parentOrdinal} pauses here`));
      resume.before(edge("⟦" + item.parentOrdinal, `Footage ${item.parentOrdinal} resumes here`));
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}

// How much text comes before a node, or up to its end.
function offset(root, node, end = false) {
  const range = root.ownerDocument.createRange();
  range.setStart(root, 0);
  if (end) range.setEndAfter(node); else range.setEndBefore(node);
  return range.toString().length;
}

function markedWord(prose, id, undo) {
  const node = wordElement(prose, id, undo);
  if (!node) throw new Error("Review mark word missing");
  return node;
}

// One box around a phrase that is already on the page.
function boxWords(prose, run, changed, undo, { className, mark }) {
  const document = prose.ownerDocument;
  const words = run.map(id => markedWord(prose, id, undo)), last = words.at(-1);
  const wrap = (first, end) => {
    const box = document.createElement("span");
    box.className = className;
    box.setAttribute("data-review-mark", mark);
    first.before(box);
    for (let node = first; node;) {
      const next = node === end ? null : node.nextSibling;
      box.append(node);
      node = next;
    }
    undo.push(() => box.replaceWith(...box.childNodes));
  };
  // The script page may wrap part of a phrase, so the box goes around whole pieces of the line,
  // unless those hold unchanged words too. Then each part of the phrase gets its own box.
  let line = words[0].parentNode;
  while (line !== prose && !line.contains(last)) line = line.parentNode;
  const piece = node => { while (node.parentNode !== line) node = node.parentNode; return node; };
  const from = piece(words[0]), to = piece(last), plain = text => text.replace(/\s+/gu, "");
  let held = "";
  for (let node = from; node; node = node === to ? null : node.nextSibling) held += node.textContent;
  if (plain(held) === plain(words.map(node => node.textContent).join(""))) { wrap(from, to); return; }
  let start = 0;
  words.forEach((node, index) => {
    if (words[index + 1]?.parentNode === node.parentNode) return;
    if (run.slice(start, index + 1).some(id => changed.includes(id))) wrap(words[start], node);
    start = index + 1;
  });
}

// A changed phrase gets one box. Words only the older side has are put back, struck out, where they were.
function mountWords(prose, { added, changed, cut }, undo) {
  const document = prose.ownerDocument;
  for (const run of added) boxWords(prose, run, changed, undo, { className: "review-words", mark: "words" });
  for (const { afterTokenId, beforeTokenId, text } of cut) {
    const node = document.createElement("del");
    node.className = "review-cut";
    node.setAttribute("data-review-mark", "cut");
    node.textContent = beforeTokenId ? text + " " : " " + text;
    if (beforeTokenId) {
      markedWord(prose, beforeTokenId, undo).before(node);
      undo.push(() => node.remove());
      continue;
    }
    // After the bracket that now closes on the word before, as r14 draws it.
    let place = markedWord(prose, afterTokenId, undo);
    const closing = [...prose.querySelectorAll('[data-z22-cap="end"]')].find(cap => place.compareDocumentPosition(cap) & 4 &&
      !prose.textContent.slice(offset(prose, place, true), offset(prose, cap)).trim());
    if (closing) place = closing;
    place.after(node);
    undo.push(() => node.remove());
  }
}

function mountMusic(root, { id, change }, { mark, tag, undo }) {
  const face = one(root, `[data-z23-face="${id}"]`).firstElementChild;
  if (change === "changed") { mark(face, "music-changed"); return; }
  const removed = change === "removed";
  mark(face, removed ? "music-removed" : "music");
  tag(face, removed ? "Removed" : "New");
  for (const cap of root.querySelectorAll(`[data-z23-bed="${id}"][data-z23-cap]`)) mark(cap, removed ? "removed-edge" : "edge");
  if (!removed) return;
  for (const part of root.querySelectorAll(`[data-z23-bed="${id}"][data-z23-part]`)) {
    part.setAttribute("data-review-gone", "");
    undo.push(() => part.removeAttribute("data-review-gone"));
  }
}

// What changed in the order of the rows, or null:
//   { kind: "moved" | "removed" | "added", rowIds }        one unbroken run of rows
//   { kind: "merged", rowIds: [kept, joined] }             two neighbors that became one
// Anything else is refused, so a review never shows a change it cannot mark. Some moves read
// equally well two ways (rows 11-13 went down, or 14-16 came up). `moved` names the rows that
// moved, for a caller that knows; without it those are refused too.
export function rowStructure(older, newer, moved = null) {
  const rows = document => document.activeDraft.blocks.filter(block => block.type !== "section");
  const before = rows(older).map(row => row.id), after = rows(newer).map(row => row.id);
  const same = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);
  const refuse = () => { throw new Error("This kind of row change is not built yet"); };
  // True when the run is unbroken wherever it appears, and everything around it kept its order.
  const explains = run => [before, after].every(list => {
    const at = list.indexOf(run[0]);
    return at < 0 || same(run, list.slice(at, at + run.length));
  }) && same(before.filter(id => !run.includes(id)), after.filter(id => !run.includes(id)));
  if (same(before, after)) return null;
  const gone = before.filter(id => !after.includes(id)), fresh = after.filter(id => !before.includes(id));
  if (gone.length && fresh.length) refuse();
  if (gone.length === 1) {
    const text = (document, id) => rows(document).find(row => row.id === id)?.text;
    const kept = before[before.indexOf(gone[0]) - 1];
    if (kept && text(older, gone[0]) && explains(gone) && text(newer, kept) === text(older, kept) + " " + text(older, gone[0])) {
      return { kind: "merged", rowIds: [kept, gone[0]] };
    }
  }
  if (gone.length || fresh.length) {
    const run = gone.length ? gone : fresh;
    if (!explains(run)) refuse();
    return { kind: gone.length ? "removed" : "added", rowIds: run };
  }
  if (moved) return moved.every(id => before.includes(id)) && explains(moved) ? { kind: "moved", rowIds: [...moved] } : refuse();
  // The shortest run that explains the new order. Two equally short ones are ambiguous.
  for (let size = 1; size < before.length; size++) {
    const runs = before.slice(0, before.length - size + 1).map((_, i) => before.slice(i, i + size)).filter(explains);
    if (runs.length > 1) refuse();
    if (runs.length) return { kind: "moved", rowIds: runs[0] };
  }
  return refuse();
}

const isCamera = payload => payload?.kind === "on_camera";
// What a card shows. Framing is a setting of the same card, not a different picture, and who
// chose it (`framingBy`) shows nowhere.
const picture = payload => JSON.stringify(isCamera(payload) ? { ...payload, framing: "", framingBy: "" } : payload);
const visuals = row => [...content(row).map(slot => ({ id: slot.id, payload: slot.payload })),
  ...(row.overlayEvents ?? []).map(event => ({ id: event.id, payload: event.payload, overlay: event }))];

const point = value => JSON.stringify(value?.anchor ? [value.kind, value.anchor.tokenId, value.anchor.affinity] : value ?? null);
const onWord = value => value?.anchor?.tokenId !== undefined;

// Where each visual starts and ends in the words, and how many words its own card covers.
function spans(row, blocks) {
  const cards = projectReturnCards(row, blocks).cards;
  const result = new Map(bracketEndpoints(row).map(bracket => {
    const card = cards.find(item => item.slotId === bracket.slotId && !item.compact);
    return [bracket.slotId, { start: bracket.startTokenId, end: bracket.lastTokenId, words: card ? card.endTokenIndexExclusive - card.startTokenIndex : 0 }];
  }));
  // A Graphic can start or end on more than a word, so its whole points are compared.
  for (const event of row.overlayEvents ?? []) result.set(event.id, { start: point(event.timing?.start), end: point(event.timing?.end), words: 0 });
  return result;
}

// Words not kept, in unbroken runs. `after` is the kept word each run follows, or null at the start.
function wordRuns(tokens, kept) {
  const found = [];
  let after = null, run = null;
  for (const token of tokens) {
    if (kept(token)) { after = token.id; run = null; }
    else if (run) run.tokens.push(token);
    else found.push(run = { after, tokens: [token] });
  }
  return found;
}
const keptWord = (old, row) => {
  const had = new Map(old.tokens.map(token => [token.id, token.value])), has = new Map(row.tokens.map(token => [token.id, token.value]));
  return token => had.get(token.id) === token.value && has.get(token.id) === token.value;
};
const bare = token => token.value.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
// Cutting the end of a sentence moves its full stop onto the word before, so that word looks
// new. It is the same word: only the ones after it were taken out.
const onlyEndCut = (gone, fresh) => gone.length > fresh.length && fresh.every((token, i) => bare(token) === bare(gone[i]));

// Changed words, by saved word identity. Words replaced by others are only boxed; words that
// were simply taken out are listed so they can be shown struck out.
function wordChanges(old, row, { cutAtStart = false } = {}) {
  const refuse = () => { throw new Error("A change in this row is not built yet: " + row.id); };
  const kept = keptWord(old, row);
  // Words that stayed must keep their order and everything else saved about them (spoken or not):
  // only new, changed and cut words are marked.
  const same = tokens => JSON.stringify(tokens.filter(kept).map(token => ({ ...token, startOffset: 0, endOffset: 0 })));
  if (same(old.tokens) !== same(row.tokens)) refuse();
  const runs = tokens => wordRuns(tokens, kept);
  const cut = [], replaced = new Set();
  const added = runs(row.tokens).flatMap(run => {
    const other = runs(old.tokens).find(item => item.after === run.after);
    if (other) replaced.add(run.after);
    if (other && onlyEndCut(other.tokens, run.tokens)) {
      const left = other.tokens.slice(run.tokens.length);
      cut.push({ afterTokenId: run.tokens.at(-1).id, text: old.text.slice(left[0].startOffset, left.at(-1).endOffset).replace(/[.,;:!?]+$/u, "") });
      return [];
    }
    return [run];
  });
  for (const run of runs(old.tokens)) {
    if (replaced.has(run.after)) continue;
    if (run.after === null && !(cutAtStart && row.tokens.length)) refuse();
    cut.push({ ...(run.after === null ? { beforeTokenId: row.tokens[0].id } : { afterTokenId: run.after }),
      text: old.text.slice(run.tokens[0].startOffset, run.tokens.at(-1).endOffset) });
  }
  if (!added.length && !cut.length) return null;
  // Two changed words with one unchanged word between them read as one changed phrase.
  const at = new Map(row.tokens.map((token, index) => [token.id, index])), boxes = [];
  for (const { tokens } of added) {
    const first = at.get(tokens[0].id), last = at.get(tokens.at(-1).id);
    if (boxes.length && first - boxes.at(-1)[1] <= 2) boxes.at(-1)[1] = last; else boxes.push([first, last]);
  }
  return { kind: "words", rowId: row.id, changed: added.flatMap(run => run.tokens.map(token => token.id)), added: boxes.map(([first, last]) => row.tokens.slice(first, last + 1).map(token => token.id)), cut };
}

// Parts of a row that only authoring and the Prompter use. No build reads them, so a Resolve review doesn't either.
const UNBUILT = { notes: [], annotations: [], performanceBeats: [] };

// Every mark inside one row that both sides have.
function rowMarks(olds, row, older, newer, cutaway, options) {
  const refuse = () => { throw new Error("A change in this row is not built yet: " + row.id); };
  const old = olds[0], marks = [];
  if (row.type !== "narration" || old.type !== "narration") {
    const rest = item => JSON.stringify({ ...item, orderKey: "", version: 0 });
    return rest(old) === rest(row) ? marks : refuse();
  }
  const before = olds.flatMap(visuals), now = visuals(row);
  const had = new Map(before.map(item => [item.id, item])), has = new Map(now.map(item => [item.id, item]));
  const kept = item => had.has(item.id) && has.has(item.id) && picture(had.get(item.id).payload) === picture(has.get(item.id).payload);
  const was = new Map(olds.flatMap(item => [...spans(item, older.activeDraft.blocks)])), is = spans(row, newer.activeDraft.blocks);

  // Nothing outside the kinds of change handled below may differ.
  const rest = item => JSON.stringify({ ...item, ...(options?.build ? UNBUILT : {}), orderKey: "", version: 0, text: "", tokens: [], primaryVisualSequence: null, overlayEvents: [] });
  const settings = item => JSON.stringify(item.overlay ? { ...item.overlay, version: 0, payload: 0, timing: { ...item.overlay.timing, start: 0, end: 0 } } : 0);
  if (rest(old) !== rest(row) || now.some(item => kept(item) && settings(had.get(item.id)) !== settings(item))) refuse();
  const joined = { text: olds.map(item => item.text).join(" "), tokens: olds.flatMap(item => item.tokens) };
  const words = wordChanges(joined, row, options);
  if (!words && joined.text !== row.text) refuse();

  const strips = new Set(compactReturns(row).map(item => item.slotId));
  for (const item of now) {
    if (kept(item)) {
      if (isCamera(item.payload) && (item.payload.framing ?? "wide") !== (had.get(item.id).payload.framing ?? "wide")) marks.push({ kind: "frame", rowId: row.id, slotId: item.id });
    } else if (isCamera(item.payload) && strips.has(item.id)) {
      marks.push({ kind: "boundary", rowId: row.id, edges: [], retimed: [], returns: [item.id] }); // Drawn as a "resumes" strip.
    } else if (item.id !== cutaway?.slotId) {
      if (isCamera(item.payload) && !fullCameraCards(row).some(card => card.slotId === item.id)) refuse(); // Not drawn on its own.
      if (item.overlay && ![item.overlay.timing?.start, item.overlay.timing?.end].every(onWord)) refuse(); // It has no brackets to mark.
      const footage = !item.overlay && item.payload.pictureKind === "clip";
      const sides = is.has(item.id) ? ["start", "end"] : [];
      marks.push({ kind: "card", rowId: row.id, slotId: item.id, timed: footage, transparent: !!item.overlay, edges: item.overlay ? [] : sides,
        overlayEdges: item.overlay ? sides.map(side => ({ slotId: item.id, side })) : [] });
    }
  }
  // A request that got its footage was answered, not removed, so it leaves no struck-out card.
  const answered = item => item.payload.pictureKind === "unresolved_visual" && was.has(item.id) &&
    now.some(other => !kept(other) && was.get(item.id).start === is.get(other.id)?.start);
  const removed = before.filter(item => !kept(item) && !answered(item));
  for (const from of olds) { // Rows that were joined each keep their own removed cards.
    const slotIds = visuals(from).map(item => item.id).filter(id => removed.some(item => item.id === id));
    if (slotIds.length) marks.push({ kind: "removed-cards", rowId: row.id, fromRowId: from.id, slotIds });
  }

  const moved = now.filter(item => kept(item) && is.has(item.id)).flatMap(item => ["start", "end"]
    .filter(side => was.get(item.id)?.[side] !== is.get(item.id)[side]).map(side => ({ slotId: item.id, side, overlay: !!item.overlay })));
  const plain = ({ slotId, side }) => ({ slotId, side });
  const edges = moved.filter(item => !item.overlay).map(plain), overlayEdges = moved.filter(item => item.overlay).map(plain);
  // A clip with its own fixed range keeps its length wherever it starts, so its time is not marked.
  const retimed = now.filter(item => kept(item) && !item.overlay && item.payload.pictureKind === "clip" && !item.payload.selectedSourceRange &&
    item.id !== cutaway?.parentId && was.get(item.id)?.words !== is.get(item.id)?.words).map(item => item.id);
  const back = item => new Map((item.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "return").map(slot => [slot.parentSlotId, slot.inpoint?.tokenId]));
  const came = new Map(olds.flatMap(item => [...back(item)]));
  const returns = [...back(row)].filter(([parent, token]) => parent !== cutaway?.parentId && came.get(parent) !== token && strips.has(parent)).map(([parent]) => parent);
  if (edges.length || overlayEdges.length || retimed.length || returns.length) {
    marks.push({ kind: "boundary", rowId: row.id, edges, retimed, ...(overlayEdges.length ? { overlayEdges } : {}), ...(returns.length ? { returns } : {}) });
  }
  if (words) marks.push(words);
  // Last check: every visual whose place was saved differently must be marked somewhere.
  if (moved.some(item => item.overlay && ![had, has].every(list => onWord(list.get(item.slotId).overlay.timing?.[item.side])))) refuse();
  const place = slot => JSON.stringify([slot.relation, slot.playoutPolicy, point(slot.boundaryBefore)]);
  const slots = new Map(olds.flatMap(content).map(slot => [slot.id, slot]));
  for (const slot of content(row)) {
    const from = slots.get(slot.id);
    if (!from || olds.length > 1 || place(from) === place(slot) || edges.some(item => item.slotId === slot.id) || !kept({ id: slot.id })) continue;
    if (!isCamera(slot.payload) || !marks.some(mark => mark.kind !== "words" && mark.kind !== "frame")) refuse();
  }
  return marks;
}

// What the older side of a History comparison had that the newer one no longer has, or has
// differently. Only things the older row really holds are listed, so nothing is ever called new.
function goneMarks(old, row, older, newer) {
  if (old.type !== "narration" || row.type !== "narration") return [];
  const has = new Map(visuals(row).map(item => [item.id, item]));
  const was = spans(old, older.activeDraft.blocks), is = spans(row, newer.activeDraft.blocks);
  const strips = new Set(compactReturns(old).map(item => item.slotId)), cameras = new Set(fullCameraCards(old).map(card => card.slotId));
  const gone = { kind: "gone", rowId: old.id, cards: [], edges: [], overlayEdges: [], retimed: [], frames: [], returns: [],
    words: { removed: [], changed: [] } };
  let undrawn = false;
  for (const item of visuals(old)) {
    const now = has.get(item.id), footage = !item.overlay && item.payload.pictureKind === "clip";
    const edges = item.overlay ? gone.overlayEdges : gone.edges;
    if (now && picture(now.payload) === picture(item.payload)) {
      if (isCamera(item.payload) && (item.payload.framing ?? "wide") !== (now.payload.framing ?? "wide")) gone.frames.push(item.id);
      if (!was.has(item.id) || !is.has(item.id)) continue;
      for (const side of ["start", "end"]) if (was.get(item.id)[side] !== is.get(item.id)[side]) edges.push({ slotId: item.id, side });
      if (footage && !item.payload.selectedSourceRange && was.get(item.id).words !== is.get(item.id).words) gone.retimed.push(item.id);
    } else if (isCamera(item.payload) && !cameras.has(item.id)) {
      if (strips.has(item.id)) gone.returns.push(item.id); else undrawn = true; // It has no card of its own to mark.
    } else {
      gone.cards.push({ slotId: item.id, change: now ? "changed" : "removed", transparent: !!item.overlay });
      if (footage) gone.retimed.push(item.id);
      const bracketed = !item.overlay || [item.overlay.timing?.start, item.overlay.timing?.end].every(onWord);
      if (was.has(item.id) && bracketed) for (const side of ["start", "end"]) edges.push({ slotId: item.id, side });
    }
  }
  const back = item => new Map((item.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "return").map(slot => [slot.parentSlotId, slot.inpoint?.tokenId]));
  const stays = back(row);
  for (const [parent, token] of back(old)) if (stays.get(parent) !== token && strips.has(parent)) gone.returns.push(parent);
  const kept = keptWord(old, row), fresh = new Map(wordRuns(row.tokens, kept).map(run => [run.after, run.tokens]));
  for (const { after, tokens } of wordRuns(old.tokens, kept)) {
    const ids = tokens.map(token => token.id), other = fresh.get(after);
    if (!other) gone.words.removed.push(ids);
    else if (onlyEndCut(tokens, other)) gone.words.removed.push(ids.slice(other.length));
    else gone.words.changed.push(ids);
  }
  const { words, kind: _kind, rowId: _rowId, ...lists } = gone;
  const marked = [...Object.values(lists), words.removed, words.changed].some(list => list.length);
  return [...(marked ? [gone] : []), ...(undrawn ? [{ kind: "undrawn", rowId: old.id }] : [])];
}

// A live save may store the same row with its fields in another order. The checks above compare
// saved text, so both sides are put in one order first: only a real difference is a change.
const inOrder = value => Array.isArray(value) ? value.map(inOrder) : value && typeof value === "object" ?
  Object.fromEntries(Object.keys(value).sort().map(key => [key, inOrder(value[key])])) : value;
const orderedScripts = new WeakMap();
const ordered = script => {
  if (!orderedScripts.has(script)) orderedScripts.set(script, { ...script, activeDraft: inOrder(script.activeDraft) });
  return orderedScripts.get(script);
};

// History compares exact saved rows, not a whole reconciliation scenario. Changes always read
// from the checkpoint to now: `newer` marks what is new or different, and `older` marks what has
// since been removed or changed. The removed cards themselves are marked on the older side.
export function reviewPassageMarks(olderScript, newerScript, rowId) {
  const older = ordered(olderScript), newer = ordered(newerScript);
  const old = older.activeDraft.blocks.find(row => row.id === rowId);
  const row = newer.activeDraft.blocks.find(row => row.id === rowId);
  if (!old || !row || row.type === "section" || old.type === "section") return { older: [], newer: [] };
  const cutaway = cutawayMarks(older, newer, rowId)[0];
  const found = [...(cutaway ? [cutaway] : []), ...rowMarks([old], row, older, newer, cutaway, { cutAtStart: true })];
  return { older: goneMarks(old, row, older, newer), newer: found.filter(mark => mark.kind !== "removed-cards") };
}

// A section heading that was removed, renamed or moved to a different row.
function sectionMarks(older, newer, structure) {
  const list = document => {
    const blocks = document.activeDraft.blocks;
    return new Map(blocks.filter(block => block.type === "section").map(block => [block.id, { title: block.title,
      rowId: blocks.slice(blocks.indexOf(block)).find(row => row.type !== "section" && !structure?.rowIds.includes(row.id))?.id ?? null }]));
  };
  const before = list(older), after = list(newer);
  if ([...after.keys()].some(id => !before.has(id))) throw new Error("A new section heading is not built yet");
  // Headings above the same row must keep their order: nothing marks which came first.
  const together = (own, other) => JSON.stringify([...own].filter(([id, { rowId }]) => other.get(id)?.rowId === rowId)
    .map(([id, { rowId }]) => [rowId, id]));
  if (together(before, after) !== together(after, before)) throw new Error("A change in the order of headings is not built yet");
  return [...before].flatMap(([id, was]) => {
    const is = after.get(id);
    if (!is) return [{ kind: "section", id, change: "removed", oldRowId: was.rowId, rowIds: [was.rowId] }];
    if (is.rowId !== was.rowId) {
      if (is.title !== was.title) throw new Error("A heading that moved and was renamed is not built yet");
      return [{ kind: "section", id, change: "moved", oldRowId: was.rowId, rowIds: [was.rowId, is.rowId] }];
    }
    return is.title === was.title ? [] : [{ kind: "section", id, change: "renamed", rowIds: [is.rowId] }];
  });
}

// Music beds: new, removed, moved (its old place is drawn as removed), or the same words with
// different settings. `spans` are the newer script's beds plus any old place still to be shown.
function musicMarks(older, newer) {
  const isMusic = span => (span.role ?? "music") === "music";
  const list = document => new Map((document.rowAudioSpans ?? []).filter(isMusic).map(span => [span.id, span]));
  // The script page draws only music, so a change to any other sound has nowhere to be marked.
  const others = document => (document.rowAudioSpans ?? []).filter(span => !isMusic(span));
  if (JSON.stringify(others(older)) !== JSON.stringify(others(newer))) throw new Error("A change to sound that isn't music is not built yet");
  const rows = (document, id) => savedMusicBrackets(document).find(bed => bed.id === id)?.rows ?? [];
  const place = span => JSON.stringify([span.startRowId, span.endRowId, span.timing?.timelineIn, span.timing?.timelineOut]);
  const before = list(older), after = list(newer), marks = [], shown = [...(newer.rowAudioSpans ?? [])];
  const gone = span => {
    const ghost = { ...span, id: "review-old-" + span.id };
    shown.push(ghost);
    marks.push({ kind: "music", id: ghost.id, change: "removed", rowIds: rows(older, span.id) });
  };
  for (const [id, span] of before) {
    const now = after.get(id);
    if (!now) gone(span);
    else if (place(span) !== place(now)) { gone(span); marks.push({ kind: "music", id, change: "new", rowIds: rows(newer, id) }); }
    else if (JSON.stringify(span) !== JSON.stringify(now)) marks.push({ kind: "music", id, change: "changed", rowIds: rows(newer, id) });
  }
  for (const id of after.keys()) if (!before.has(id)) marks.push({ kind: "music", id, change: "new", rowIds: rows(newer, id) });
  if (marks.some(mark => !mark.rowIds.length)) throw new Error("This change to music is not built yet"); // The page can't draw it.
  return { marks, spans: shown };
}

// Everything the review marks between two script documents, and the newer document as the
// review draws it. Throws when a row differs in a way none of the marks cover.
export function reviewChange(older, newer, { moved = null, unreadable = {} } = {}) {
  const structure = rowStructure(older, newer, moved);
  const before = new Map(older.activeDraft.blocks.map(row => [row.id, row]));
  const cutaways = new Map(cutawayMarks(older, newer).map(mark => [mark.rowId, mark]));
  const inside = newer.activeDraft.blocks.filter(row => row.type !== "section" && before.has(row.id)).flatMap(row => {
    const joined = structure?.kind === "merged" && structure.rowIds[0] === row.id;
    const cutaway = cutaways.get(row.id);
    return [...(cutaway ? [cutaway] : []), ...rowMarks((joined ? structure.rowIds : [row.id]).map(id => before.get(id)), row, older, newer, cutaway, { build: true })];
  });
  const music = musicMarks(older, newer);
  return { marks: [...inside, ...sectionMarks(older, newer, structure), ...music.marks, ...transitionMarks(older, newer, unreadable)], structure,
    document: music.spans.length ? { ...newer, rowAudioSpans: music.spans } : newer };
}

// The two sides as the review shows them. Only the newer side is marked. When both sides
// changed the same row since they last agreed (`base`), each shows its own change instead.
export function reviewSides(change, direction) {
  const [first, second] = direction === "inbound" ? ["RESOLVE", "SCRIPT"] : ["SCRIPT", "RESOLVE"];
  const plain = (document, structure = null) => ({ document, marks: [], structure, older: null });
  // Each side also says what plays at its dividers, and which of them the change turned into or from a cut.
  // Only Resolve can hold a transition VERA can't read.
  const unreadable = change.transitions?.unreadable ?? [];
  const divided = (sides, focus) => {
    const cuts = new Set(focus.filter(mark => mark.kind === "transition" && !(mark.before && mark.after)).map(mark => mark.boundary));
    return { focus, sides: Object.fromEntries(Object.entries(sides).map(([surface, side]) =>
      [surface, side.document ? { ...side, transitions: transitionsOf(side.document, surface === "RESOLVE" ? unreadable : []), cuts } : side])) };
  };
  if (change.base) {
    const sides = { SCRIPT: change.script, RESOLVE: change.resolve };
    const marked = Object.fromEntries(Object.entries(sides).map(([surface, document]) => [surface, { ...reviewChange(change.base, document, surface === "RESOLVE" ? { unreadable: { newer: unreadable } } : {}), older: change.base }]));
    const focus = Object.values(marked).flatMap(side => side.marks);
    if (direction === "outbound") {
      const { kind, rowIds } = marked.RESOLVE.structure ?? {};
      marked.RESOLVE = { ...plain(change.resolve), moved: kind === "moved" ? rowIds : [] };
    }
    return divided({ ...marked, ...(change.combined ? { RESULT: plain(change.combined) } : {}) }, focus);
  }
  if (!change.older || !change.newer) return divided({ [first]: plain(change.newer ?? null), [second]: plain(change.older ?? null) }, []);
  const found = reviewChange(change.older, change.newer, { moved: change.moved, unreadable: { [direction === "inbound" ? "newer" : "older"]: unreadable } });
  return divided({ [first]: { ...found, older: change.older },
    // Once an update is verified in the new timeline, Resolve shows the same rows as the script.
    [second]: change.applied ? plain(change.newer) : plain(change.older, found.structure) }, found.marks);
}
