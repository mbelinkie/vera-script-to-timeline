// The review layer's change marks (#138 inbound, #128 outbound), drawn over the
// live script rows. Nothing here draws a row: every card, bracket and connector
// belongs to the script page, so a change there shows up in the review too.
// Marks attach to the rows' saved identities (slot and token ids), never to positions.
import { compactReturns, projectReturnCards } from "./z35-data.js";
import { visualOrdinals } from "./z20-card-order.js";
import { wordElement } from "./narration-region.js";
import { bracketEndpoints } from "./z22-data.js";
import { savedMusicBrackets } from "./z23-music-model.js";

const content = row => (row?.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content");

// A full-frame cutaway that only the newer side has, inside a visual that carries on after it
// (C09). Every other added visual is an ordinary new card (rowMarks).
export function cutawayMarks(older, newer) {
  const before = new Map(older.activeDraft.blocks.map(row => [row.id, row]));
  return newer.activeDraft.blocks.flatMap(row => {
    const old = before.get(row.id);
    if (row.type !== "narration" || !old) return [];
    const known = new Set(content(old).map(slot => slot.id));
    const spoken = row.tokens.filter(token => token.spoken !== false);
    const { cards } = projectReturnCards(row, newer.activeDraft.blocks);
    const ordinals = visualOrdinals(row, newer);
    return content(row).filter(slot => slot.relation?.kind === "cutaway" && !known.has(slot.id) &&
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
          mark(one(block, `[data-z34-cap="${slotId}"][data-overlay-cap="${side === "start" ? "open" : "close"}"]`), "overlay-edge");
        }
        continue;
      }
      const time = slotId => one(block, `[data-z31-placement="${slotId}"] [data-df-node="0.1.1.1"]`);
      const cap = (slotId, side) => {
        const node = one(block, `[data-z22-slot="${slotId}"][data-z22-cap="${side}"]`);
        mark(node, "edge");
        // The Viewer page leaves a cutaway's opening bracket blank. A review must show where
        // the picture starts, so the glyph comes back from the bracket's own number.
        const glyph = node.getAttribute("data-z22-glyph");
        if (!glyph) {
          node.setAttribute("data-z22-glyph", "⟦" + node.getAttribute("data-z22-ordinal"));
          undo.push(() => node.setAttribute("data-z22-glyph", glyph ?? ""));
        }
      };
      if (item.kind === "boundary") {
        for (const { slotId, side } of item.edges) cap(slotId, side);
        for (const slotId of item.retimed) mark(time(slotId), "time");
        for (const slotId of item.returns ?? []) mark(one(block, `[data-z35-return][data-z35-slot="${slotId}"]`).children[1], "chip");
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
      const chip = one(block, `[data-z35-return][data-z35-slot="${item.parentId}"]`).children[1];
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

// A changed phrase gets one box. Words only the older side has are put back, struck out, where they were.
function mountWords(prose, { added, cut }, undo) {
  const document = prose.ownerDocument;
  const word = id => {
    const node = wordElement(prose, id, undo);
    if (!node) throw new Error("Review mark word missing");
    return node;
  };
  for (const run of added) {
    const words = run.map(word), last = words.at(-1);
    // The script page may wrap part of a phrase, so the box goes around whole pieces of the line.
    let line = words[0].parentNode;
    while (line !== prose && !line.contains(last)) line = line.parentNode;
    const piece = node => { while (node.parentNode !== line) node = node.parentNode; return node; };
    const nodes = [piece(words[0]), piece(last)];
    const box = document.createElement("span");
    box.className = "review-words";
    box.setAttribute("data-review-mark", "words");
    nodes[0].before(box);
    let node = nodes[0];
    while (node) {
      const next = node === nodes.at(-1) ? null : node.nextSibling;
      box.append(node);
      node = next;
    }
    undo.push(() => box.replaceWith(...box.childNodes));
  }
  for (const { afterTokenId, text } of cut) {
    const node = document.createElement("del");
    node.className = "review-cut";
    node.setAttribute("data-review-mark", "cut");
    node.textContent = " " + text;
    // After the bracket that now closes on the word before, as r14 draws it.
    let place = word(afterTokenId);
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
// What a card shows. Framing is a setting of the same card, not a different picture.
const picture = payload => JSON.stringify(isCamera(payload) ? { ...payload, framing: "" } : payload);
const visuals = row => [...content(row).map(slot => ({ id: slot.id, payload: slot.payload })),
  ...(row.overlayEvents ?? []).map(event => ({ id: event.id, payload: event.payload, overlay: event }))];

// Where each visual starts and ends in the words, and how many words its own card covers.
function spans(row, blocks) {
  const cards = projectReturnCards(row, blocks).cards;
  const result = new Map(bracketEndpoints(row).map(bracket => {
    const card = cards.find(item => item.slotId === bracket.slotId && !item.compact);
    return [bracket.slotId, { start: bracket.startTokenId, end: bracket.lastTokenId, words: card ? card.endTokenIndexExclusive - card.startTokenIndex : 0 }];
  }));
  for (const event of row.overlayEvents ?? []) {
    result.set(event.id, { start: event.timing?.start?.anchor?.tokenId, end: event.timing?.end?.anchor?.tokenId, words: 0 });
  }
  return result;
}

// Changed words, by saved word identity. Words replaced by others are only boxed; words that
// were simply taken out are listed so they can be shown struck out.
function wordChanges(old, row) {
  const had = new Map(old.tokens.map(token => [token.id, token.value])), has = new Map(row.tokens.map(token => [token.id, token.value]));
  const kept = token => had.get(token.id) === token.value && has.get(token.id) === token.value;
  const runs = tokens => {
    const found = [];
    let after = null, run = null;
    for (const token of tokens) {
      if (kept(token)) { after = token.id; run = null; }
      else if (run) run.tokens.push(token);
      else found.push(run = { after, tokens: [token] });
    }
    return found;
  };
  const bare = token => token.value.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  const cut = [], replaced = new Set();
  const added = runs(row.tokens).flatMap(run => {
    const other = runs(old.tokens).find(item => item.after === run.after);
    if (other) replaced.add(run.after);
    // Cutting the end of a sentence moves its full stop onto the word before, so that word looks
    // new. It is the same word: only the ones after it were taken out.
    if (other && other.tokens.length > run.tokens.length && run.tokens.every((token, i) => bare(token) === bare(other.tokens[i]))) {
      const left = other.tokens.slice(run.tokens.length);
      cut.push({ afterTokenId: run.tokens.at(-1).id, text: old.text.slice(left[0].startOffset, left.at(-1).endOffset).replace(/[.,;:!?]+$/u, "") });
      return [];
    }
    return [run];
  });
  for (const run of runs(old.tokens)) {
    if (replaced.has(run.after)) continue;
    if (run.after === null) throw new Error("A change in this row is not built yet: " + row.id);
    cut.push({ afterTokenId: run.after, text: old.text.slice(run.tokens[0].startOffset, run.tokens.at(-1).endOffset) });
  }
  if (!added.length && !cut.length) return null;
  // Two changed words with one unchanged word between them read as one changed phrase.
  const at = new Map(row.tokens.map((token, index) => [token.id, index])), boxes = [];
  for (const { tokens } of added) {
    const first = at.get(tokens[0].id), last = at.get(tokens.at(-1).id);
    if (boxes.length && first - boxes.at(-1)[1] <= 2) boxes.at(-1)[1] = last; else boxes.push([first, last]);
  }
  return { kind: "words", rowId: row.id, added: boxes.map(([first, last]) => row.tokens.slice(first, last + 1).map(token => token.id)), cut };
}

// Every mark inside one row that both sides have.
function rowMarks(olds, row, older, newer, cutaway) {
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
  const rest = item => JSON.stringify({ ...item, orderKey: "", version: 0, text: "", tokens: [], primaryVisualSequence: null, overlayEvents: [] });
  const settings = item => JSON.stringify(item.overlay ? { ...item.overlay, version: 0, payload: 0, timing: { ...item.overlay.timing, start: 0, end: 0 } } : 0);
  if (rest(old) !== rest(row) || now.some(item => kept(item) && settings(had.get(item.id)) !== settings(item))) refuse();
  const joined = { text: olds.map(item => item.text).join(" "), tokens: olds.flatMap(item => item.tokens) };
  const words = wordChanges(joined, row);
  if (!words && joined.text !== row.text) refuse();

  for (const item of now) {
    if (kept(item)) {
      if (isCamera(item.payload) && (item.payload.framing ?? "wide") !== (had.get(item.id).payload.framing ?? "wide")) marks.push({ kind: "frame", rowId: row.id, slotId: item.id });
    } else if (item.id !== cutaway?.slotId) {
      const footage = !item.overlay && item.payload.pictureKind === "clip";
      const sides = is.has(item.id) ? ["start", "end"] : [];
      marks.push({ kind: "card", rowId: row.id, slotId: item.id, timed: footage, transparent: !!item.overlay, edges: item.overlay ? [] : sides,
        overlayEdges: item.overlay ? sides.map(side => ({ slotId: item.id, side })) : [] });
    }
  }
  // A request that got its footage was answered, not removed, so it leaves no struck-out card.
  const answered = item => item.payload.pictureKind === "unresolved_visual" && now.some(other => !kept(other));
  const removed = before.filter(item => !kept(item) && !answered(item));
  if (removed.length) marks.push({ kind: "removed-cards", rowId: row.id, slotIds: removed.map(item => item.id) });

  const moved = now.filter(item => kept(item) && is.has(item.id)).flatMap(item => ["start", "end"]
    .filter(side => was.get(item.id)?.[side] !== is.get(item.id)[side]).map(side => ({ slotId: item.id, side, overlay: !!item.overlay })));
  const plain = ({ slotId, side }) => ({ slotId, side });
  const edges = moved.filter(item => !item.overlay).map(plain), overlayEdges = moved.filter(item => item.overlay).map(plain);
  // A clip with its own fixed range keeps its length wherever it starts, so its time is not marked.
  const retimed = now.filter(item => kept(item) && !item.overlay && item.payload.pictureKind === "clip" && !item.payload.selectedSourceRange &&
    item.id !== cutaway?.parentId && was.get(item.id)?.words !== is.get(item.id)?.words).map(item => item.id);
  const back = item => new Map((item.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "return").map(slot => [slot.parentSlotId, slot.inpoint?.tokenId]));
  const came = new Map(olds.flatMap(item => [...back(item)]));
  const strips = new Set(compactReturns(row).map(item => item.slotId));
  const returns = [...back(row)].filter(([parent, token]) => parent !== cutaway?.parentId && came.get(parent) !== token && strips.has(parent)).map(([parent]) => parent);
  if (edges.length || overlayEdges.length || retimed.length || returns.length) {
    marks.push({ kind: "boundary", rowId: row.id, edges, retimed, ...(overlayEdges.length ? { overlayEdges } : {}), ...(returns.length ? { returns } : {}) });
  }
  if (words) marks.push(words);
  return marks;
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
  const list = document => new Map((document.rowAudioSpans ?? []).map(span => [span.id, span]));
  const rows = (document, id) => savedMusicBrackets(document).find(bed => bed.id === id)?.rows ?? [];
  const place = span => JSON.stringify([span.startRowId, span.endRowId, span.timing?.timelineIn, span.timing?.timelineOut]);
  const before = list(older), after = list(newer), marks = [], shown = [...after.values()];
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
  return { marks, spans: shown };
}

// Everything the review marks between two script documents, and the newer document as the
// review draws it. Throws when a row differs in a way none of the marks cover.
export function reviewChange(older, newer, { moved = null } = {}) {
  const structure = rowStructure(older, newer, moved);
  const before = new Map(older.activeDraft.blocks.map(row => [row.id, row]));
  const cutaways = new Map(cutawayMarks(older, newer).map(mark => [mark.rowId, mark]));
  const inside = newer.activeDraft.blocks.filter(row => row.type !== "section" && before.has(row.id)).flatMap(row => {
    const joined = structure?.kind === "merged" && structure.rowIds[0] === row.id;
    const cutaway = cutaways.get(row.id);
    return [...(cutaway ? [cutaway] : []), ...rowMarks((joined ? structure.rowIds : [row.id]).map(id => before.get(id)), row, older, newer, cutaway)];
  });
  const music = musicMarks(older, newer);
  return { marks: [...inside, ...sectionMarks(older, newer, structure), ...music.marks], structure,
    document: music.spans.length ? { ...newer, rowAudioSpans: music.spans } : newer };
}

// The two sides as the review shows them. Only the newer side is marked. When both sides
// changed the same row since they last agreed (`base`), each shows its own change instead.
export function reviewSides(change, direction) {
  const [first, second] = direction === "inbound" ? ["RESOLVE", "SCRIPT"] : ["SCRIPT", "RESOLVE"];
  const plain = (document, structure = null) => ({ document, marks: [], structure, older: null });
  if (change.base) {
    const sides = { SCRIPT: change.script, RESOLVE: change.resolve };
    const marked = Object.fromEntries(Object.entries(sides).map(([surface, document]) => [surface, { ...reviewChange(change.base, document), older: change.base }]));
    const focus = Object.values(marked).flatMap(side => side.marks);
    if (direction === "outbound") marked.RESOLVE = plain(change.resolve);
    return { sides: { ...marked, ...(change.combined ? { RESULT: plain(change.combined) } : {}) }, focus };
  }
  if (!change.older || !change.newer) return { sides: { [first]: plain(change.newer ?? null), [second]: plain(change.older ?? null) }, focus: [] };
  const found = reviewChange(change.older, change.newer, change);
  return { sides: { [first]: { ...found, older: change.older },
    // Once an update is verified in the new timeline, Resolve shows the same rows as the script.
    [second]: change.applied ? plain(change.newer) : plain(change.older, found.structure) }, focus: found.marks };
}
