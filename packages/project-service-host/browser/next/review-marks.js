// The review layer's change marks (#138 inbound, #128 outbound), drawn over the
// live script rows. Nothing here draws a row: every card, bracket and connector
// belongs to the script page, so a change there shows up in the review too.
// Marks attach to the rows' saved identities (slot and token ids), never to positions.
import { projectReturnCards } from "./z35-data.js";
import { visualOrdinals } from "./z20-card-order.js";
import { wordElement } from "./narration-region.js";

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
      mark(one(block, `[data-z31-placement="${item.parentId}"] [data-df-node="0.1.1.1"]`), "time");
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
