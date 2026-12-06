import { savedNarrationRows } from "./narration-data.js";
import { createNarrationRow } from "./narration-region.js";

// Join by saved block identity, never by row position. Validate the entire
// join before publishing any prose so a malformed mount cannot show partial data.
export function mountNarration(root, savedDocument, viewport, template) {
  const rows = savedNarrationRows(savedDocument);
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
    const rights = [...block.children].filter(cell => cell.getAttribute("data-z20-mount") === "right");
    const right = rights[0];
    if (!needsProse || !row || row.type !== type ||
        block.getAttribute("data-rowband") !== id ||
        rights.length !== 1 || right.getAttribute("data-rowid") !== id) {
      throw new Error("Invalid Z20 narration slot: " + id);
    }
    const strips = [...right.children].filter(child => child.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) {
      throw new Error("Invalid Z20 narration strip: " + id);
    }
    joined.set(id, right);
  }
  if (joined.size !== expected.size) throw new Error("Missing Z20 narration slot");

  const mounts = rows.map(row => ({
    right: joined.get(row.id),
    prose: createNarrationRow(root.ownerDocument, row, viewport, template),
  }));
  const dispose = () => { for (const { prose } of mounts) prose.remove(); };
  try {
    // Preserve the existing right-cell strip and its controls. Narration is a
    // sibling, not a child of the strip or a separate scrolling container.
    for (const { right, prose } of mounts) right.append(prose);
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
