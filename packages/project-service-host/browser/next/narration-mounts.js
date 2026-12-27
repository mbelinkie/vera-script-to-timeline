import { savedNarrationRows } from "./narration-data.js";
import { createNarrationRow } from "./narration-region.js";
import { z20Blocks } from "./z20-model.js";

// Join by saved block identity, never by row position. Validate the entire
// join before publishing any prose so a malformed mount cannot show partial data.
export function mountNarration(root, savedDocument, viewport, template, { viewer = false, editable = false } = {}) {
  const rows = savedNarrationRows(savedDocument);
  // The row frame's name for each row (r36 cmRowName), so the prose label matches it.
  const names = new Map(z20Blocks(savedDocument).map(block => [block.id, block.name]));
  const expected = new Map();
  for (const row of rows) {
    if (typeof row.id !== "string" || !row.id || expected.has(row.id)) {
      throw new Error("Invalid or duplicate saved narration identity");
    }
    expected.set(row.id, row);
  }
  if (root.id !== "z20-script" || root.querySelector("[data-prose]")) {
    throw new Error("Invalid or already populated narration root");
  }
  const seen = new Set(), joined = new Map();
  for (const block of root.children) {
    const id = block.getAttribute("data-z20-block");
    if (!id || seen.has(id)) throw new Error("Invalid or duplicate Z20 block identity");
    seen.add(id);
    const kind = block.getAttribute("data-z20-kind");
    const type = block.getAttribute("data-z20-row-kind");
    const needsProse = kind === "row" && (type === "narration" || type === "direction");
    if (!needsProse && !expected.has(id)) continue;
    const row = expected.get(id);
    const cells = side => [...block.children].filter(cell => cell.getAttribute("data-z20-mount") === side);
    const lefts = cells("left"), rights = cells("right");
    const left = lefts[0], right = rights[0];
    if (!needsProse || !row || row.type !== type ||
        block.getAttribute("data-rowband") !== id ||
        lefts.length !== 1 || left.getAttribute("data-leftcell") !== id ||
        rights.length !== 1 || right.getAttribute("data-rowid") !== id) {
      throw new Error("Invalid Z20 narration slot: " + id);
    }
    const strips = [...right.children].filter(child => child.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) {
      throw new Error("Invalid Z20 narration strip: " + id);
    }
    joined.set(id, left);
  }
  if (joined.size !== expected.size) throw new Error("Missing Z20 narration slot");

  const mounts = rows.map(row => ({
    left: joined.get(row.id),
    prose: createNarrationRow(root.ownerDocument, row, viewport, template, { name: names.get(row.id), viewer, editable }),
  }));
  const dispose = () => { for (const { prose } of mounts) prose.remove(); };
  try {
    // The locked design holds the prose in the row's left cell (a direct child,
    // after the comment row marks). The right cell keeps only its row strip, so
    // later cards can mount there. No separate scrolling container is created.
    for (const { left, prose } of mounts) left.append(prose);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    resize(size) {
      // The captured prose trees are identical at both supported sizes;
      // switching the variant preserves saved text, token and mount identity.
      for (const { prose } of mounts) prose.setAttribute("data-df-variant", size);
    },
  };
}
