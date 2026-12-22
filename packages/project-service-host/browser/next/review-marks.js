// The review layer's change marks (#138 inbound, #128 outbound), drawn over the
// live script rows. Nothing here draws a row: every card, bracket and connector
// belongs to the script page, so a change there shows up in the review too.
// Marks attach to the rows' saved identities (slot and token ids), never to positions.
import { projectReturnCards } from "./z35-data.js";
import { visualOrdinals } from "./z20-card-order.js";
import { wordElement } from "./narration-region.js";
import { bracketEndpoints } from "./z22-data.js";

const content = row => (row?.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content");

// Pilot scope: a full-frame cutaway that only the newer side has (C09). Other
// kinds of change return no marks; the caller must not present them as reviewed.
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
      known.has(slot.relation.parentSlotId)).flatMap(slot => {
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

export function mountMarks(root, marks) {
  const document = root.ownerDocument;
  const undo = [];
  const mark = (node, value) => {
    node.setAttribute("data-review-mark", value);
    undo.push(() => node.removeAttribute("data-review-mark"));
  };
  const tag = node => {
    const label = document.createElement("span");
    label.className = "review-new";
    label.textContent = "New";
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
  const dispose = () => { while (undo.length) undo.pop()(); };
  try {
    for (const item of marks) {
      const block = one(root, `[data-z20-block="${item.rowId}"]`);
      const time = slotId => one(block, `[data-z31-placement="${slotId}"] [data-df-node="0.1.1.1"]`);
      if (item.kind === "boundary") {
        for (const { slotId, side } of item.edges) mark(one(block, `[data-z22-slot="${slotId}"][data-z22-cap="${side}"]`), "edge");
        for (const slotId of item.retimed) mark(time(slotId), "time");
        continue;
      }
      const card = one(block, `[data-z31-placement="${item.slotId}"]`);
      mark(card, "card");
      tag(card);
      const label = card.getAttribute("aria-label");
      card.setAttribute("aria-label", "New. " + label);
      undo.push(() => card.setAttribute("aria-label", label));
      const chip = one(block, `[data-z35-return][data-z35-slot="${item.parentId}"]`).children[1];
      mark(chip, "chip");
      tag(chip);
      for (const side of ["start", "end"]) {
        const cap = one(block, `[data-z22-slot="${item.slotId}"][data-z22-cap="${side}"]`);
        mark(cap, "edge");
        // The Viewer page leaves a cutaway's opening bracket blank. A review must show where
        // the new picture starts, so the glyph comes back from the bracket's own number.
        const glyph = cap.getAttribute("data-z22-glyph");
        if (!glyph) {
          cap.setAttribute("data-z22-glyph", "⟦" + cap.getAttribute("data-z22-ordinal"));
          undo.push(() => cap.setAttribute("data-z22-glyph", glyph ?? ""));
        }
      }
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

// What changed in the rows themselves: { kind: "moved" | "removed", rowIds } or null. Pilot
// scope (C05, C07): one unbroken run of rows, moved or removed. Anything else is refused, so
// a review never shows a change it cannot mark.
export function rowStructure(older, newer) {
  const ids = document => document.activeDraft.blocks.map(block => block.id);
  const before = ids(older), after = ids(newer);
  const gone = before.filter(id => !after.includes(id));
  const sections = new Set([...older.activeDraft.blocks, ...newer.activeDraft.blocks]
    .filter(block => block.type === "section").map(block => block.id));
  const same = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);
  const refuse = () => { throw new Error("This kind of row change is not built yet"); };
  // True when taking this run out of both sides leaves the same rows in the same order.
  const explains = run => {
    const at = after.indexOf(run[0]);
    return (at < 0 || same(run, after.slice(at, at + run.length))) &&
      same(before.filter(id => !run.includes(id)), after.filter(id => !run.includes(id)));
  };
  if (same(before, after)) return null;
  let found;
  if (gone.length) {
    const start = before.indexOf(gone[0]);
    if (!same(gone, before.slice(start, start + gone.length)) || !explains(gone)) refuse();
    found = { kind: "removed", rowIds: gone };
  } else {
    // The shortest run that explains the new order. Two equally short ones are ambiguous.
    for (let size = 1; !found && size < before.length; size++) {
      const runs = before.slice(0, before.length - size + 1).map((_, i) => before.slice(i, i + size)).filter(explains);
      if (runs.length > 1) refuse();
      if (runs.length) found = { kind: "moved", rowIds: runs[0] };
    }
  }
  if (!found || found.rowIds.some(id => sections.has(id))) refuse();
  return found;
}

// A cut point that moved between two visuals the row already had (C07).
export function boundaryMarks(older, newer) {
  const before = new Map(older.activeDraft.blocks.map(row => [row.id, row]));
  return newer.activeDraft.blocks.flatMap(row => {
    const old = before.get(row.id);
    const ids = item => content(item).map(slot => slot.id).join();
    if (row.type !== "narration" || !old || ids(old) !== ids(row)) return [];
    const was = new Map(bracketEndpoints(old).map(bracket => [bracket.slotId, bracket]));
    const edges = bracketEndpoints(row).flatMap(({ slotId, startTokenId, lastTokenId }) => [
      ...(was.get(slotId)?.startTokenId === startTokenId ? [] : [{ slotId, side: "start" }]),
      ...(was.get(slotId)?.lastTokenId === lastTokenId ? [] : [{ slotId, side: "end" }]),
    ]);
    return edges.length ? [{ kind: "boundary", rowId: row.id, edges, retimed: [...new Set(edges.map(edge => edge.slotId))] }] : [];
  });
}

// Everything the review marks between two script documents. Throws when a row differs in a
// way neither kind of mark covers.
export function reviewChange(older, newer) {
  const marks = [...cutawayMarks(older, newer), ...boundaryMarks(older, newer)];
  const cut = new Set(marks.filter(mark => !mark.kind).map(mark => mark.rowId));
  const before = new Map(older.activeDraft.blocks.map(row => [row.id, row]));
  // Where a row sits and where a visual starts are marked; nothing else may differ.
  const rest = row => JSON.stringify({ ...row, orderKey: "", version: 0, primaryVisualSequence: content(row).map(
    slot => ({ ...slot, version: 0, boundaryBefore: slot.payload.kind === "on_camera" ? slot.boundaryBefore : null })) });
  for (const row of newer.activeDraft.blocks) {
    const old = before.get(row.id);
    if (old && !cut.has(row.id) && rest(old) !== rest(row)) throw new Error("A change in this row is not built yet: " + row.id);
  }
  return { marks, structure: rowStructure(older, newer) };
}
