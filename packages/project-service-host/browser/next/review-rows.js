// Which rows a review shows, and everything drawn from the older script beside the newer one:
// the old place of a moved or removed row, a removed heading, and removed or hidden cards.
//
// The script page allows each row once per page, and that rule stays. The newer side's rows
// are one ordinary mount. Anything old is a second, separate mount of the same row code,
// fed from the older document and kept in its own shadow root. So saved ids are never
// rewritten, no element id repeats, and a mark on the new place cannot land on the old one.
import { createRegionRuntime } from "./region-runtime.js";
import { drawDividers } from "./review-transitions.js";
import { savedMusicBrackets } from "./z23-music-model.js";

// Review mounts the rows as Viewer, without authoring gap controls or the
// floating-panel region. Omit only that authoring-only shared dependency;
// orderedStyles still validates every other dependency in the isolated stage.
export function readOnlyReviewRegion(region) {
  if (region.id !== "z20-rows" || !region.sharedStyles) return region;
  return { ...region, sharedStyles: region.sharedStyles.filter(file => file !== "z70-floating-shell.generated.css") };
}

const NEIGHBORS = 1;
const DORMANT = "Dormant · hidden in Resolve · preserved";

// The rows to show from one side, as a script document the row regions can draw.
// `rowIds` are the changed rows, `structure` a change in their order (see rowStructure).
export function reviewWindow(full, { rowIds, structure, documents, neighbors = 0, all = false }, { before = false, after = false } = {}) {
  const blocks = full.activeDraft.blocks, rows = blocks.filter(block => block.type !== "section");
  let shown;
  const gaps = [];
  if (all) shown = blocks;
  else if (structure) {
    // Both places with their neighbors. Rows left out between two distant places leave a gap.
    const near = new Set(documents.flatMap(document => {
      const ids = document.activeDraft.blocks.filter(block => block.type !== "section").map(block => block.id);
      return structure.rowIds.flatMap(id => ids.includes(id)
        ? ids.slice(Math.max(0, ids.indexOf(id) - NEIGHBORS), ids.indexOf(id) + 1 + NEIGHBORS) : []);
    }));
    for (const id of rowIds) near.add(id); // Rows changed in other ways at the same time.
    const visible = rows.filter(row => near.has(row.id));
    shown = blocks.slice(blocks.indexOf(visible[0]), blocks.indexOf(visible.at(-1)) + 1)
      .filter((block, index, list) => block.type === "section" ? near.has(list[index + 1]?.id) : near.has(block.id));
    visible.forEach((row, index) => { if (index && rows.indexOf(row) !== rows.indexOf(visible[index - 1]) + 1) gaps.push(row.id); });
  } else {
    const at = rows.flatMap((row, index) => rowIds.includes(row.id) ? [index] : []);
    if (!at.length) throw new Error("The changed row is missing from this side");
    const first = rows[Math.max(0, Math.min(...at) - neighbors - Number(before))], last = rows[Math.min(rows.length - 1, Math.max(...at) + neighbors + Number(after))];
    shown = blocks.slice(blocks.indexOf(first), blocks.indexOf(last) + 1);
  }
  const heading = blocks[blocks.indexOf(shown[0]) - 1];
  if (heading?.type === "section") shown = [heading, ...shown];
  const visible = new Set(shown.map(block => block.id));
  // A music bracket needs all its rows. The ones outside the review are drawn but folded away.
  const folded = new Set(savedMusicBrackets(full).filter(bed => bed.rows.some(id => visible.has(id)))
    .flatMap(bed => bed.rows).filter(id => !visible.has(id)));
  return {
    document: { ...full, activeDraft: { ...full.activeDraft,
      blocks: blocks.filter(block => visible.has(block.id) || folded.has(block.id)) } },
    gaps,
    collapse(root) {
      const found = [...root.children].filter(node => folded.has(node.getAttribute("data-z20-block")));
      for (const row of found) row.setAttribute("data-review-folded", "");
      return () => { for (const row of found) row.removeAttribute("data-review-folded"); };
    },
  };
}

// Some blocks of the older script, drawn by the script page's own code in a sealed shadow root.
function createCopy({ document, compact, regions, el }, older, blocks, kind) {
  const { rowAudioSpans: _, ...rest } = older; // Music belongs to the script as it is now.
  const old = { ...rest, activeDraft: { ...older.activeDraft, blocks } };
  const host = el("div", "old-rows", "", { inert: "" });
  const shadow = host.attachShadow({ mode: "open" });
  const slot = { id: "review-old-rows", mount(ctx) {
    ctx.slots.set("rowMount", shadow.firstElementChild);
    ctx.defer(() => ctx.slots.delete("rowMount"));
  } };
  const runtime = createRegionRuntime({ document, frame: host, status: null, compact,
    params: new URLSearchParams(), edits: undefined }, [slot, ...regions]);
  let receipt;
  return {
    host, shadow, mounted: false,
    load(project, headerContext) {
      receipt = { project, headerContext, head: { projectId: older.projectId, revision: 1, digest: "", document: old } };
      return runtime.loadStateStyles(receipt);
    },
    // The host must already be on the page: connectors are measured while they are drawn.
    mount() {
      // The same style sheets the script rows use, shared with this shadow root.
      shadow.adoptedStyleSheets = [...document.adoptedStyleSheets];
      shadow.replaceChildren(el("div", "old-body", "", { "data-review-old": kind }));
      const ready = runtime.mount(receipt);
      this.mounted = true;
      return ready;
    },
    dispose() { this.mounted = false; runtime.dispose(); },
    close: () => runtime.close(),
  };
}

const band = (root, id) => {
  const found = [...root.children].filter(node => node.getAttribute("data-z20-block") === id);
  if (found.length !== 1) throw new Error("Review row missing or repeated: " + id);
  return found[0];
};

export function addBadge(el, card, { text, tone = "note" }, undo) {
  const badge = el("span", "badge", (tone === "warning" ? "⚠ " : "") + text, { "data-review-tone": tone });
  card.append(badge);
  undo.push(() => badge.remove());
}

// Everything around the rows of one side. `side` comes from reviewSides.
export function createReviewRows({ document, compact, regions, el, side, change, missing }) {
  const tools = { document, compact, regions, el };
  const { structure, older, marks } = side;
  const blocks = older?.activeDraft.blocks ?? [];
  const copies = [];
  const copy = (list, kind) => { const made = createCopy(tools, older, list, kind); copies.push(made); return made; };
  const oldPlace = older && ["moved", "removed"].includes(structure?.kind)
    ? copy(blocks.filter(block => structure.rowIds.includes(block.id)), structure.kind) : null;
  const headings = older ? marks.filter(mark => mark.kind === "section" && mark.oldRowId)
    .map(mark => ({ mark, copy: copy(blocks.filter(block => block.id === mark.id), "section") })) : [];
  const cards = marks.filter(mark => mark.kind === "removed-cards").map(mark => ({ mark, copy: copy(blocks.filter(block => block.id === mark.fromRowId), "cards") }));

  const header = (text, relation, tone) => {
    const node = el("div", "band-header", "", tone ? { "data-review-tone": tone } : {});
    node.append(el("span", "", text), ...(relation ? [el("span", "band-relation", relation)] : []));
    return node;
  };

  function draw(root, { gaps }, undo, ready) {
    const put = (target, node, where = "before") => { target[where](node); undo.push(() => node.remove()); return node; };
    const start = made => { undo.push(() => made.dispose()); ready.push(made.mount()); };
    // A frame around a run of neighboring rows, and any heading between them.
    const frame = (ids, tone, title) => {
      const nodes = [...root.children].filter(node => node.hasAttribute("data-z20-block") && !node.hasAttribute("data-review-folded"));
      const run = nodes.slice(nodes.indexOf(band(root, ids[0])), nodes.indexOf(band(root, ids.at(-1))) + 1);
      run.forEach((row, index) => {
        const last = index === run.length - 1;
        row.setAttribute("data-review-moved", index ? last ? "last" : "middle" : last ? "only" : "first");
        row.setAttribute("data-review-tone", tone);
        if (!title && !index) row.setAttribute("data-review-top", "");
        undo.push(() => { for (const name of ["data-review-moved", "data-review-tone", "data-review-top"]) row.removeAttribute(name); });
      });
      if (title) { title.setAttribute("data-review-new-place", ""); put(run[0], title); }
    };

    let oldPlaceNode;
    const precedingRemovedHeadings = new Set();
    if (oldPlace) {
      const removed = structure.kind === "removed", count = structure.rowIds.length;
      const at = blocks.findIndex(row => row.id === structure.rowIds[0]);
      let before = at - 1;
      const next = blocks[removed ? blocks.findIndex(row => row.id === structure.rowIds.at(-1)) + 1 : at + count];
      if (removed) {
        // The row run excludes headings. Only step past headings explicitly removed
        // from the current document, and keep their copies ahead of the removed rows.
        const currentIds = new Set(side.document.activeDraft.blocks.map(block => block.id));
        while (blocks[before]?.type === "section" && !currentIds.has(blocks[before].id)
          && headings.some(({ mark }) => mark.id === blocks[before].id && mark.change === "removed")) {
          precedingRemovedHeadings.add(blocks[before--].id);
        }
      }
      const previous = blocks[before];
      const place = el("div", "old-place", "", { "data-review-old": structure.kind });
      place.append(header(removed ? `Removed · ${count} ${count === 1 ? "row" : "rows"}` : "Moved from here", change.relation), oldPlace.host);
      if (!previous && !next) throw new Error("The old row position has no surviving anchor");
      put(previous ? band(root, previous.id) : band(root, next.id), place, previous ? "after" : "before");
      oldPlaceNode = place;
      start(oldPlace);
    }
    const [relation, ids] = [change.relation, structure?.rowIds];
    if (structure?.kind === "moved" && older) frame(ids, "new", header("Moved here", relation));
    if (structure?.kind === "added") {
      if (older) frame(ids, "added");
      else {
        const list = change.newer.activeDraft.blocks.filter(row => row.type !== "section").map(row => row.id), at = list.indexOf(ids[0]);
        const line = el("div", "missing", missing);
        if (at) put(band(root, list[at - 1]), line, "after"); else put(band(root, list[at + ids.length]), line);
      }
    }
    if (structure?.kind === "merged") {
      if (older) frame(ids.slice(0, 1), "new", header("Merged row", relation));
      else frame(ids, "neutral", header(`${ids.length} rows`, relation, "neutral"));
    }
    for (const id of gaps) put(band(root, id), el("div", "gap", "⋯", { "aria-hidden": "true" }));
    if (older && change.crossing) {
      const rowsOf = change.crossing.map(id => marks.find(mark => mark.kind === "card" && mark.slotId === id)?.rowId);
      if (rowsOf.includes(undefined)) throw new Error("The visual that crosses a heading is missing");
      frame(rowsOf, "neutral");
    }
    for (const { mark, copy: made } of headings) {
      const place = el("div", "old-heading", "", { "data-review-old": mark.change });
      place.append(made.host);
      const target = band(root, mark.oldRowId);
      put(precedingRemovedHeadings.has(mark.id) ? oldPlaceNode : target, place);
      start(made);
      const title = made.shadow.querySelector("h2");
      title.append(el("span", "new", mark.change === "removed" ? "Removed" : "Moved from here"));
    }
    for (const { mark, copy: made } of cards) removedCards(root, mark, made, put, start);
    drawDividers({ el, root, side, wontFit: older ? change.transitions?.wontFit : undefined, undo,
      oldPlace: oldPlaceNode && { box: oldPlaceNode, rows: oldPlace.shadow } });
  }

  function removedCards(root, mark, made, put, start) {
    const right = [...band(root, mark.rowId).children].find(cell => cell.getAttribute("data-z20-mount") === "right");
    const own = [...right.children].filter(node => node.hasAttribute("data-next-card-order"));
    // A replaced visual sits under its replacement. Otherwise the old cards follow the row's own.
    // Either way they come after the strip that says what plays next.
    let at = own.findLastIndex(card => mark.slotIds.includes(card.getAttribute("data-next-card-slot")));
    if (at < 0) at = own.length - 1; else while (own[at + 1]?.hasAttribute("data-z35-return")) at++;
    const place = own[at];
    const strip = right.querySelector(":scope > [data-rowstrip]");
    const dormant = !!change.dormant;
    const box = el("div", "old-cards", "", { "data-review-old": dormant ? "dormant" : "removed" });
    if (dormant) {
      const toggle = el("button", "dormant", "▸ " + DORMANT, { "aria-expanded": "false" });
      toggle.addEventListener("click", () => {
        const open = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", String(open));
        toggle.textContent = (open ? "▾ " : "▸ ") + DORMANT;
        box.toggleAttribute("data-review-open", open);
      });
      box.append(toggle);
    }
    const spoken = el("span", "spoken");
    box.append(spoken, made.host);
    if (place) put(place, box, "after"); else put(strip, box, "after");
    start(made);
    const old = made.shadow.querySelector(`[data-rowid="${mark.fromRowId}"]`);
    const named = [];
    for (const node of [...old.children]) {
      const id = node.hasAttribute("data-slot") ? node.getAttribute("data-next-card-slot") : null;
      if (!id || !mark.slotIds.includes(id)) continue;
      named.push(node.getAttribute("aria-label"));
      node.setAttribute("data-review-gone", dormant ? "dormant" : "removed");
      node.append(dormant ? el("span", "badge", DORMANT) : el("span", "new", "Removed"));
    }
    if (named.length !== mark.slotIds.length) throw new Error("Review mark target missing or repeated: removed card");
    // The copy itself is sealed off, so a screen reader hears what it shows from here.
    spoken.textContent = (dormant ? DORMANT : "Removed") + ": " + named.join(" ");
  }

  return {
    roots: () => copies.filter(made => made.mounted).map(made => made.shadow),
    load: (project, headerContext) => Promise.all(copies.map(made => made.load(project, headerContext))),
    mount(root, view) {
      const undo = [], ready = [];
      const dispose = () => { while (undo.length) undo.pop()(); };
      try { draw(root, view, undo, ready); } catch (error) { dispose(); throw error; }
      return { ready: Promise.all(ready), dispose };
    },
    close: () => { for (const made of copies) made.close(); },
  };
}
