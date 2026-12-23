// #2034: a script with no rows has no divider to hold + Add row. It is drawn as
// S03 r36 draws an empty section: a dashed box with + Add row always in view.
import { rowGaps, rowSections } from "../rows-editor.js";
import { blankRow } from "./z50-script-writer.js";

const addFocus = { selector: "[data-z20-first-row] button" };

export function mountFirstRow(root, savedDocument, edits, newId = () => crypto.randomUUID()) {
  const blocks = savedDocument.activeDraft.blocks;
  if (!edits?.writable || rowSections(blocks).some(section => section.rows.length)) return () => {};
  const box = root.ownerDocument.createElement("div");
  box.id = "z20-first-row";
  box.className = "z20-first-row";
  box.setAttribute("data-z20-first-row", "");
  const button = root.ownerDocument.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", "Add row");
  button.textContent = "+ Add row";
  box.append(button);
  // Every child of the script itself is a row or a heading.
  root.after(box);
  let busy = false;
  button.addEventListener("click", async () => {
    if (busy || !edits.writable) return;
    busy = true;
    try {
      const row = blankRow(newId(), newId);
      await edits.action({ kind: "create_row", row, destination: rowGaps(blocks).at(-1) }, "Add row",
        { undoFocus: addFocus, after: { rowId: row.id, offset: 0 }, message: "Row added." });
    } finally { busy = false; }
  });
  const sync = () => { box.hidden = !edits.writable; };
  const unsubscribe = edits.subscribe(sync);
  return () => { unsubscribe(); box.remove(); };
}
