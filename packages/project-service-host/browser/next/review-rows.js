// Which rows a review shows, and how a moved or removed row is shown at its old place.
//
// The script page allows each row once per page, and that rule stays. The newer side's rows
// are one ordinary mount. The old place is a second, separate mount of the same row code,
// fed from the older document and kept in its own shadow root. So saved ids are never
// rewritten, no element id repeats, and a mark on the new place cannot land on the old one.
import { createRegionRuntime } from "./region-runtime.js";
import { savedMusicBrackets } from "./z23-music-model.js";

const NEIGHBORS = 1;

// The rows to show from one side, as a script document the row regions can draw.
export function reviewWindow(full, { rowId, structure, older, newer }, { before = false, after = false } = {}) {
  const blocks = full.activeDraft.blocks;
  const at = blocks.findIndex(row => row.id === rowId);
  let shown;
  if (structure) {
    // Both places with their neighbors, and everything between them.
    const near = [older, newer].flatMap(document => {
      const rows = document.activeDraft.blocks.filter(block => block.type !== "section").map(block => block.id);
      return structure.rowIds.flatMap(id => rows.includes(id)
        ? rows.slice(Math.max(0, rows.indexOf(id) - NEIGHBORS), rows.indexOf(id) + 1 + NEIGHBORS) : []);
    });
    const places = blocks.flatMap((block, index) => near.includes(block.id) ? [index] : []);
    shown = blocks.slice(Math.min(...places), Math.max(...places) + 1);
  } else shown = blocks.slice(Math.max(0, at - Number(before)), at + 1 + Number(after));
  const heading = blocks[blocks.indexOf(shown[0]) - 1];
  if (heading?.type === "section") shown = [heading, ...shown];
  const visible = new Set(shown.map(block => block.id));
  // A music bracket needs all its rows. The ones outside the review are drawn but folded away.
  const folded = new Set(savedMusicBrackets(full).filter(bed => bed.rows.some(id => visible.has(id)))
    .flatMap(bed => bed.rows).filter(id => !visible.has(id)));
  return {
    document: { ...full, activeDraft: { ...full.activeDraft,
      blocks: blocks.filter(block => visible.has(block.id) || folded.has(block.id)) } },
    collapse(root) {
      const rows = [...root.children].filter(node => folded.has(node.getAttribute("data-z20-block")));
      for (const row of rows) row.setAttribute("data-review-folded", "");
      return () => { for (const row of rows) row.removeAttribute("data-review-folded"); };
    },
  };
}

export function createOldPlace({ document, compact, change, regions, el }) {
  const { structure, relation, older } = change;
  const removed = structure.kind === "removed", count = structure.rowIds.length;
  const blocks = older.activeDraft.blocks;
  const start = blocks.findIndex(row => row.id === structure.rowIds[0]);
  const previous = blocks[start - 1], next = blocks[start + count];
  const { rowAudioSpans: _, ...rest } = older; // Music belongs to the script as it is now.
  const old = { ...rest, activeDraft: { ...older.activeDraft, blocks: blocks.slice(start, start + count) } };
  const host = el("div", "old-rows", "", { inert: "" });
  const shadow = host.attachShadow({ mode: "open" });
  const slot = { id: "review-old-rows", mount(ctx) {
    ctx.slots.set("rowMount", shadow.firstElementChild);
    ctx.defer(() => ctx.slots.delete("rowMount"));
  } };
  const runtime = createRegionRuntime({ document, frame: host, status: null, compact,
    params: new URLSearchParams(), edits: undefined }, [slot, ...regions]);
  let receipt, mounted = false;
  const header = text => {
    const node = el("div", "band-header");
    node.append(el("span", "", text), el("span", "band-relation", relation));
    return node;
  };
  const band = (root, id) => {
    const found = [...root.children].filter(node => node.getAttribute("data-z20-block") === id);
    if (found.length !== 1) throw new Error("Review row missing or repeated: " + id);
    return found[0];
  };
  return {
    roots: () => mounted ? [shadow] : [],
    load(project, headerContext) {
      receipt = { project, headerContext, head: { projectId: older.projectId, revision: 1, digest: "", document: old } };
      return runtime.loadStateStyles(receipt);
    },
    mount(root) {
      const undo = [() => { mounted = false; runtime.dispose(); }];
      const dispose = () => { while (undo.length) undo.pop()(); };
      try {
        const place = el("div", "old-place", "", { "data-review-old": structure.kind });
        place.append(header(removed ? `Removed · ${count} ${count === 1 ? "row" : "rows"}` : "Moved from here"), host);
        if (previous) band(root, previous.id).after(place);
        else band(root, next.id).before(place);
        undo.push(() => place.remove());
        // The same style sheets the script rows use, shared with this shadow root.
        shadow.adoptedStyleSheets = [...document.adoptedStyleSheets];
        shadow.replaceChildren(el("div", "old-body", "", { "data-review-old": structure.kind }));
        const ready = runtime.mount(receipt);
        mounted = true;
        if (!removed) structure.rowIds.forEach((id, index) => {
          const row = band(root, id);
          row.setAttribute("data-review-moved", index ? index === count - 1 ? "last" : "middle" : count === 1 ? "only" : "first");
          undo.push(() => row.removeAttribute("data-review-moved"));
          if (index) return;
          const title = header("Moved here");
          title.setAttribute("data-review-new-place", "");
          row.before(title);
          undo.push(() => title.remove());
        });
        return { ready, dispose };
      } catch (error) { dispose(); throw error; }
    },
    close: () => runtime.close(),
  };
}
