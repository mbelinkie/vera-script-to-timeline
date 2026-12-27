// Read-only saved comparison. The History owner supplies verified snapshots and
// owns picker/Back/scope invalidation; this stage owns no requests or edits.
import { readOnlyReviewRegion, reviewWindow } from "./review-rows.js";
import { mountMarks, mountOverlayMarks, reviewPassageMarks } from "./review-marks.js";
import { isFootage, visualOrdinals, z32Kind } from "./z20-card-order.js";
import { z32CardData } from "./z32-card-model.js";
import { createRegionRuntime } from "./region-runtime.js";
import { instantiate as page } from "./dfz-page-shell.generated.js";
import { instantiate as body } from "./dfz-doc-body-shell.generated.js";

const MAX_MOUNT_ROWS = 12;
const sides = ["before", "after"];
const labels = { before: "Checkpoint", after: "Current saved revision" };
const kinds = { added: "Added", removed: "Removed", moved: "Moved", edited: "Edited" };
const markTitles = { before: "Removed or changed since this checkpoint", after: "New or changed since the checkpoint" };
const visualLabels = new Map([["still", "Still Image"], ["web-capture", "Web Capture"], ["placeholder", "Onscreen Placeholder"],
  ["need-to-find", "Need to Find"], ["undefined", "Visual Undefined"]]);
const surfaces = { row: "Row", section: "Section", visual: "Visual", overlay: "Graphic overlay",
  supporting_item: "Supporting item", transition: "Transition", audio_cue: "Audio cue",
  reference: "Reference", stash_item: "Stash item", document: "Document" };
const rowAt = (document, id) => document.activeDraft.blocks.find(row => row.id === id) ??
  (document.stash ?? []).flatMap(bundle => bundle.rows).find(row => row.id === id);
const prose = row => row?.text ?? row?.title ?? (row?.type === "visual_only" ? "Visual-only row" : "");
const location = loc => loc ? [loc.area === "draft" ? "Draft" : loc.area === "stash" ? "Stash" : "Document",
  loc.sectionTitle, loc.area !== "document" ? "Position " + (loc.index + 1) : null].filter(Boolean).join(" · ") : "Not present";

// The structured child location index is relative to its parent collection.
function rowLocation(snapshot, loc) {
  if (!loc?.rowId || loc.area !== "draft") return loc;
  const index = snapshot.activeDraft.blocks.findIndex(row => row.id === loc.rowId);
  return index < 0 ? loc : { ...loc, index };
}

export function passageSelection(passages, key, step = 0) {
  if (!passages.length) return null;
  const at = passages.findIndex(passage => passage.key === key);
  return passages[Math.max(0, Math.min(passages.length - 1, (at < 0 ? 0 : at) + step))];
}

export function passageTitle(passage) {
  const item = passage.after?.item ?? passage.before?.item;
  const name = prose(item) || item?.payload?.title || item?.title || "";
  return (surfaces[passage.surface] ?? passage.surface) + (name ? ": " + name.slice(0, 100) : "") +
    " — " + [...new Set(passage.changes.flatMap(change => change.kinds))].map(kind => kinds[kind]).join(", ");
}

// Cross-row visual moves can have a different source row from the passage's
// group anchor. Offer each real row separately; never mount a giant span between them.
export function passageRows(passage, side, snapshot) {
  const locations = passage.changes.map(change => change[side + "Location"]).filter(Boolean);
  const ids = [...new Set(locations.map(loc => loc.rowId).filter(Boolean))];
  const anchor = passage[side];
  if (anchor?.rowId && !ids.includes(anchor.rowId)) ids.push(anchor.rowId);
  if (passage.surface === "section" && anchor?.area === "draft") ids.push(passage.entityId);
  return ids.map(id => ({ id, row: rowAt(snapshot, id), loc: locations.find(loc => loc.rowId === id) ?? anchor }))
    .filter(item => item.row);
}

// If a row is missing, context comes from its nearest retained neighbors in
// the other saved draft, never from the same numeric offset in the new draft.
function retainedNeighbor(snapshot, other, id) {
  const old = other.activeDraft.blocks;
  const at = old.findIndex(block => block.id === id);
  if (at < 0) return null;
  for (let distance = 1; distance < old.length; distance++) {
    for (const index of [at - distance, at + distance]) {
      const neighbor = old[index];
      if (neighbor && snapshot.activeDraft.blocks.some(block => block.id === neighbor.id)) return neighbor.id;
    }
  }
  return null;
}

export function passageView(comparison, passage, side, rowId, context) {
  const snapshot = comparison[side], other = comparison[side === "before" ? "after" : "before"];
  const rows = passageRows(passage, side, snapshot);
  const selected = rows.find(row => row.id === rowId) ?? rows[0];
  const absent = !passage[side] && !selected;
  const blocks = snapshot.activeDraft.blocks;
  const id = selected?.id ?? (absent && context ? retainedNeighbor(snapshot, other, passage.entityId) : null);
  const block = blocks.find(row => row.id === id);
  // Stash is not an active draft; never pretend that its rows have the same
  // renderer semantics. Keep its real saved text and outline context.
  const stash = (snapshot.stash ?? []).flatMap(bundle => bundle.rows);
  const outline = snapshot.stashOutline ?? stash.map(row => ({ rowId: row.id }));
  const stashAt = outline.findIndex(entry => entry.rowId === selected?.id);
  const stashContext = context && selected?.loc?.area === "stash" && stashAt >= 0
    ? outline.slice(Math.max(0, stashAt - 1), stashAt + 2)
      .filter(entry => entry.rowId !== selected.id)
      .map(entry => stash.find(row => row.id === entry.rowId)).filter(Boolean) : [];
  let view = null;
  if (block) {
    if (block.type === "section") {
      const at = blocks.indexOf(block);
      view = { document: { ...snapshot, activeDraft: { ...snapshot.activeDraft,
        blocks: blocks.slice(Math.max(0, at - Number(context)), at + 1 + Number(context)) } },
        collapse: () => () => {} };
    } else {
      view = reviewWindow(snapshot, { rowIds: [id], neighbors: 0 }, { before: context, after: context });
    }
    // reviewWindow can fold a long music bed: don't mount an unbounded
    // collection just to show one passage. The exact saved text remains visible.
    if (view.document.activeDraft.blocks.length > MAX_MOUNT_ROWS) view = null;
  }
  const rowChange = passage.changes.find(change => change.surface === "row" && change.entityId === selected?.id);
  const frame = rowChange?.kinds.find(kind => ["moved", "added", "removed"].includes(kind)) ?? null;
  let marks = [], markFallback = false;
  if (selected && block && block.type !== "section" && view) {
    try {
      const found = reviewPassageMarks(comparison.before, comparison.after, id);
      marks = found[side === "before" ? "older" : "newer"].filter(mark => mark.kind !== "undrawn");
      markFallback = (side === "before" && found.older.some(mark => mark.kind === "undrawn")) ||
        (!found.older.length && !found.newer.length && passage.changes.some(c => c.kinds.includes("edited")));
    } catch { markFallback = true; }
  }
  return { selected, rows, absent, view, marks, markFallback, frame, stashContext, contextOnly: absent && !!view };
}

const shorten = text => text.length > 120 ? text.slice(0, 120).replace(/\s+\S*$/u, "") + "…" : text;
const quote = text => "“" + shorten(text) + "”";

// The drawn rows are a picture to a screen reader, so every mark is also said in words above them.
// The checkpoint only says what has gone or changed since; the current side only what is new to it.
export function markNotes(model, side, snapshot) {
  const old = side === "before", row = model.selected?.row, notes = [];
  if (model.frame === "removed") notes.push("Whole row removed since");
  if (model.frame === "added") notes.push("Whole row is new");
  if (model.frame === "moved") notes.push(old ? "Row moved from here since" : "Row moved here");
  if (!model.marks.length) return notes;
  const slots = new Map([...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content"), ...(row.overlayEvents ?? [])]
    .map(item => [item.id, item]));
  const ordinals = visualOrdinals(row, snapshot);
  const name = slotId => {
    const payload = slots.get(slotId)?.payload, detail = z32CardData(payload)?.detail;
    const type = payload?.kind === "on_camera" ? "On Camera" : payload?.pictureKind === "graphic" ? "Graphic" :
      isFootage(payload) ? "Footage" : visualLabels.get(z32Kind(payload)) ?? "Visual";
    return type + (ordinals.has(slotId) ? " " + ordinals.get(slotId) : "") + (detail ? ", " + shorten(detail) : "");
  };
  const values = new Map(row.tokens.map(token => [token.id, token.value]));
  const say = ids => quote(ids.map(tokenId => values.get(tokenId)).join(" "));
  const each = (label, items) => { if (items.length) notes.push(label + ": " + [...new Set(items)].join(", ")); };
  const of = kind => model.marks.filter(mark => mark.kind === kind);
  if (old) {
    const [gone] = of("gone");
    const cards = change => gone.cards.filter(card => card.change === change).map(card => card.slotId);
    each("Visual removed since", cards("removed").map(name));
    each("Visual changed since", cards("changed").map(name));
    each("Words removed since", gone.words.removed.map(say));
    each("Words changed since", gone.words.changed.map(say));
    const marked = new Set(gone.cards.map(card => card.slotId));
    each("Start, end or length changed since", [...gone.edges, ...gone.overlayEdges].map(edge => edge.slotId)
      .concat(gone.retimed, gone.returns).filter(slotId => !marked.has(slotId)).map(name));
    each("Framing changed since", gone.frames.map(name));
    return notes;
  }
  // A cutaway mark has no kind of its own: it is a new picture inside one that carries on.
  each("New visual", model.marks.filter(mark => mark.kind === "card" || mark.parentId).map(mark => name(mark.slotId)));
  for (const words of of("words")) {
    each("New words", words.added.map(say));
    each("Words cut, shown struck through", words.cut.map(item => quote(item.text)));
  }
  each("New start, end or length", [...of("boundary").flatMap(mark => [...mark.edges, ...(mark.overlayEdges ?? [])].map(edge => edge.slotId)
    .concat(mark.retimed, mark.returns ?? [])), ...model.marks.flatMap(mark => mark.parentId ?? [])].map(name));
  each("New framing", of("frame").map(mark => name(mark.slotId)));
  return notes;
}

// Explicit saved anchor facts, including anchors the shared review layer cannot
// mark. The quoted word is resolved only in this exact saved row.
export function savedAnchorFacts(change, side, snapshot) {
  const loc = change[side + "Location"];
  if (!loc || !["visual", "overlay"].includes(change.surface)) return [];
  const item = loc.item, row = rowAt(snapshot, loc.rowId);
  const facts = [];
  const point = (value, label) => {
    if (!value) return;
    const anchor = value.anchor ?? value;
    if (anchor.tokenId) {
      const anchorRow = anchor.blockId ? rowAt(snapshot, anchor.blockId) : row;
      const token = anchorRow?.tokens?.find(word => word.id === anchor.tokenId &&
        (anchor.quotedWord === undefined || word.value === anchor.quotedWord));
      facts.push(label + ": " + (anchor.affinity ? anchor.affinity + " " : "") +
        (token ? "“" + token.value + "”" : "saved token " + anchor.tokenId));
    } else facts.push(label + ": " + JSON.stringify(value));
  };
  point(item.boundaryBefore, "Boundary");
  point(item.timing?.start, "Start");
  point(item.timing?.end, "End");
  return facts;
}

const node = (document, tag, text, attrs = {}) => {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (tag === "button") element.type = "button";
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
};

export function historyRowRegions(regions, ids) {
  return ids.map(id => {
    const region = regions.find(item => item.id === id);
    if (!region) throw Error("Missing shared review row region: " + id);
    return readOnlyReviewRegion(region);
  });
}

// The paired review's exact row regions and generated shell, but no
// reconciliation rail, ghost copies, decisions, edits or live media capability.
// A private stylesheet registry preserves the live editor's cascade.
async function mountSavedRows({ document, host, view, marks, revision, current, own, rowId, frame }) {
  const [{ regions }, { ROW_REGIONS }] = await Promise.all([import("./regions-index.js"), import("./review-surface.js")]);
  if (!current()) return;
  const shadow = host.attachShadow({ mode: "open" });
  const stage = node(document, "div", null, { id: "review-stage", class: "review-stage review-half-width" });
  shadow.append(stage);
  const chosen = historyRowRegions(regions, ROW_REGIONS);
  const shell = { id: "history-review-stage", styleOrder: 1,
    styles: ["dfz-page-shell.generated.css", "dfz-doc-body-shell.generated.css"],
    mount(ctx) {
      const sheet = page(document, ctx.viewport(), {}), rows = body(document, ctx.viewport(), {});
      sheet.id = "next-narration";
      sheet.classList.add("review-sheet");
      rows.id = "next-doc-body";
      const column = node(document, "div", null, { class: "review-column" });
      column.append(rows); sheet.append(column); stage.append(sheet);
      ctx.slots.set("rowMount", rows);
      ctx.defer(() => { ctx.slots.delete("rowMount"); sheet.remove(); });
      ctx.onResize(() => { for (const part of [sheet, rows]) part.setAttribute("data-df-variant", ctx.viewport()); });
    } };
  const markRegion = { id: "history-review-marks", styleOrder: 1000, styles: ["review.css"],
    mount(ctx) {
      const root = ctx.requireSlot("z20Root");
      ctx.defer(view.collapse(root));
      if (frame && rowId) {
        const row = [...root.children].find(node => node.getAttribute("data-z20-block") === rowId);
        if (row) {
          row.setAttribute("data-review-moved", "only");
          row.setAttribute("data-review-top", "");
          row.setAttribute("data-review-tone", frame === "moved" ? "neutral" : frame);
          ctx.defer(() => {
            for (const name of ["data-review-moved", "data-review-top", "data-review-tone"]) row.removeAttribute(name);
          });
        }
      }
      ctx.defer(mountMarks(root, marks));
    } };
  const overlayRegion = { id: "history-review-overlay-marks", styleOrder: 1001, styles: ["review-marks.css"],
    mount(ctx) { ctx.defer(mountOverlayMarks(ctx.requireSlot("z20Root"), marks)); } };
  const connector = chosen.find(region => region.id === "z34-connectors");
  const ordered = [shell, ...chosen.filter(region => region !== connector), markRegion, connector, overlayRegion];
  const compact = document.defaultView.matchMedia("(max-width: 1151px)");
  const snapshot = view.document;
  const receipt = { project: { projectId: snapshot.projectId }, headerContext: { mode: "local", role: "viewer" },
    head: { projectId: snapshot.projectId, revision, document: snapshot } };
  const runtime = createRegionRuntime({ document, frame: host, compact, status: null, styleRoot: shadow,
    params: new URLSearchParams(), edits: undefined }, ordered);
  own(() => runtime.close());
  try {
    runtime.prepare();
    await runtime.loadBaseStyles(receipt);
    if (!current()) { runtime.close(); return; }
    await runtime.loadStateStyles(receipt);
    if (!current()) { runtime.close(); return; }
    await runtime.mount(receipt);
    if (!current()) { runtime.close(); return; }
  } catch (error) {
    runtime.close();
    throw error;
  }
}

// A pending mount may settle after a selection/close. Its result must be
// disposed, never installed in the next stage. Withdraw the old host at once.
export function createStageOwner() {
  let generation = 0, dispose = null, closed = false;
  const clear = () => { generation++; const old = dispose; dispose = null; old?.(); };
  return {
    async replace(mount, failed) {
      if (closed) return;
      clear();
      const at = generation, current = () => !closed && generation === at;
      try {
        const own = cleanup => {
          if (!current()) { cleanup?.(); return; }
          const old = dispose;
          dispose = cleanup;
          old?.();
        };
        const cleanup = await mount(current, own);
        if (cleanup) own(cleanup);
      } catch (error) { if (current()) failed(error); }
    },
    clear,
    close() { if (!closed) { closed = true; clear(); } },
  };
}

function appendFacts(document, root, comparison, passage) {
  for (const change of passage.changes) {
    const item = node(document, "article", null, { class: "history-visual-fact" });
    item.append(node(document, "strong", (surfaces[change.surface] ?? change.surface) + " · " +
      change.kinds.map(kind => kinds[kind]).join(" + ") + (change.fields.length ? " · " + change.fields.join(", ") : "")));
    const pair = node(document, "div", null, { class: "history-visual-fact-pair" });
    for (const side of sides) {
      const loc = change[side + "Location"], part = node(document, "div");
      part.append(node(document, "b", labels[side]), node(document, "p", location(rowLocation(comparison[side], loc))));
      const text = loc && prose(loc.item);
      if (text) part.append(node(document, "p", text, { class: "history-visual-prose" }));
      for (const fact of savedAnchorFacts(change, side, comparison[side])) part.append(node(document, "p", fact));
      if (change[side]) {
        const detail = node(document, "details");
        detail.append(node(document, "summary", "Saved " + (change.fields.length ? "changed fields" : "content")),
          node(document, "pre", JSON.stringify(change.fields.length ?
            Object.fromEntries(change.fields.map(field => [field, Object.hasOwn(change[side].content, field)
              ? change[side].content[field] : "(not present)"])) : change[side].content, null, 2)));
        part.append(detail);
      }
      pair.append(part);
    }
    item.append(pair); root.append(item);
  }
}

/** Mount only the comparison body. The outer History owner can retain the
 * returned view state on a redraw and must close before removing its host. */
export function mountHistoryVisualCompare({ document, host, comparison, checkpoint,
  initial = {}, mountRows = mountSavedRows, onState = () => {} }) {
  const passages = comparison.passages;
  const state = { key: passageSelection(passages, initial.key)?.key,
    context: !!initial.context, rowIds: { ...initial.rowIds } };
  const owners = Object.fromEntries(sides.map(side => [side, createStageOwner()]));
  const close = () => { try { owners.before.close(); } finally { owners.after.close(); } };
  const root = node(document, "section", null, { class: "history-visual-compare", "aria-label": "Saved visual comparison" });
  host.append(root);
  const count = comparison.truncated ? "Showing " + comparison.changes.length + " of " + comparison.totalChanges + " changes" :
    comparison.totalChanges + (comparison.totalChanges === 1 ? " change" : " changes");
  root.append(node(document, "h2", "Compare with now"),
    node(document, "p", (checkpoint?.name ?? "Checkpoint") + " · Revision " + comparison.fromRevision +
      (checkpoint ? (checkpoint.approval ? " · Approved" : " · Not approved") : "") +
      " → Current saved revision " + comparison.toRevision),
    node(document, "p", count, { role: "status" }));
  if (!passages.length) {
    root.append(node(document, "p", "No supported saved Script changes between these revisions."));
    return { close() { try { close(); } finally { root.remove(); } }, state: () => ({ ...state, rowIds: { ...state.rowIds } }), settled: () => Promise.resolve() };
  }
  const controls = node(document, "div", null, { class: "history-visual-controls" });
  const previous = node(document, "button", "Previous passage", { "data-history-visual-control": "previous" });
  const next = node(document, "button", "Next passage", { "data-history-visual-control": "next" });
  const picker = node(document, "select", null, { "aria-label": "Changed passage", "data-history-visual-control": "passage" });
  for (const [i, passage] of passages.entries()) picker.append(node(document, "option", (i + 1) + ". " + passageTitle(passage), { value: passage.key }));
  const context = node(document, "button", "Show surrounding rows", { "aria-pressed": "false", "data-history-visual-control": "context" });
  controls.append(previous, picker, next, context);
  const content = node(document, "div", null, { class: "history-visual-content" });
  root.append(controls, node(document, "p", "Red marks in the checkpoint show what has been removed or changed since. Green marks in the current saved revision show what is new."), content);
  let pending = Promise.resolve();
  const changePassage = key => { state.key = key; state.rowIds = {}; draw(); };
  previous.addEventListener("click", () => changePassage(passageSelection(passages, state.key, -1).key));
  next.addEventListener("click", () => changePassage(passageSelection(passages, state.key, 1).key));
  picker.addEventListener("change", () => changePassage(passageSelection(passages, picker.value).key));
  context.addEventListener("click", () => { state.context = !state.context; draw(); });
  function draw() {
    for (const side of sides) owners[side].clear();
    pending = Promise.resolve();
    const passage = passageSelection(passages, state.key), at = passages.indexOf(passage);
    picker.value = passage.key;
    // A focused button that turns off would drop the keyboard out of the dialog.
    const focused = document.activeElement, ends = [[previous, at === 0, next], [next, at === passages.length - 1, previous]];
    for (const [button, off] of ends) button.disabled = off;
    for (const [button, off, other] of ends) if (off && focused === button) (other.disabled ? picker : other).focus();
    context.textContent = state.context ? "Hide surrounding rows" : "Show surrounding rows";
    context.setAttribute("aria-pressed", String(state.context));
    content.replaceChildren(node(document, "h3", (at + 1) + " of " + passages.length + " · " + passageTitle(passage)));
    const pair = node(document, "div", null, { class: "history-visual-pair" });
    const mounts = [];
    // Each side owns its isolated read-only renderer. Both are visible for the
    // same passage and each independently disposes a superseded mount.
    for (const side of sides) {
      const model = passageView(comparison, passage, side, state.rowIds[side], state.context);
      state.rowIds[side] = model.selected?.id;
      const column = node(document, "section", null, { class: "history-visual-side", "data-history-visual-side": side });
      pair.append(column);
      const heading = node(document, "div", null, { class: "history-visual-side-heading" });
      heading.append(node(document, "h4", labels[side]),
        node(document, "p", location(rowLocation(comparison[side], model.selected?.loc ?? passage[side]))));
      if (model.rows.length > 1) {
        const key = "row-" + side;
        const rowPicker = node(document, "select", null, { "aria-label": labels[side] + " row in selected passage",
          "data-history-visual-control": key });
        for (const row of model.rows) rowPicker.append(node(document, "option", (prose(row.row) || row.row.type).slice(0, 100), { value: row.id }));
        rowPicker.value = state.rowIds[side];
        rowPicker.addEventListener("change", () => { state.rowIds[side] = rowPicker.value; draw();
          content.querySelector('[data-history-visual-control="' + key + '"]')?.focus(); });
        heading.append(rowPicker);
      }
      column.append(heading);
      const excerpt = node(document, "div");
      if (model.absent) excerpt.append(node(document, "p", "Not present in this saved revision." +
        (model.contextOnly ? " Showing retained neighboring context." : "")));
      if (model.selected && prose(model.selected.row)) excerpt.append(node(document, "p", prose(model.selected.row), { class: "history-visual-prose" }));
      column.append(excerpt);
      const surrounding = node(document, "div");
      if (state.context && (model.view || model.stashContext.length)) {
        const contextRows = model.view ? model.view.document.activeDraft.blocks.filter(row => row.id !== model.selected?.id) : model.stashContext;
        const contextList = node(document, "ul", null, { "aria-label": labels[side] + " surrounding rows" });
        for (const row of contextRows) if (prose(row)) contextList.append(node(document, "li", prose(row)));
        if (contextList.children.length) surrounding.append(contextList);
      }
      column.append(surrounding);
      const marked = node(document, "div"), notes = markNotes(model, side, comparison[side]);
      if (notes.length) {
        const list = node(document, "ul", null, { class: "history-visual-marks", "aria-label": markTitles[side] });
        for (const note of notes) list.append(node(document, "li", note));
        marked.append(list);
      }
      column.append(marked);
      const notice = node(document, "p", model.markFallback ? "Some changes use exact saved details instead of inline marks." :
        !model.view && !model.absent ? "Shared row view unavailable for this passage; exact saved details below." : "");
      column.append(notice);
      const canvas = node(document, "div", null, { class: "history-visual-canvas" });
      column.append(canvas);
      if (!model.view) continue;
      const visual = node(document, "div", null, { class: "history-visual-stage", inert: "", "aria-hidden": "true" });
      canvas.append(visual);
      const revision = side === "before" ? comparison.fromRevision : comparison.toRevision;
      mounts.push(owners[side].replace(async (current, own) => {
        const args = { document, view: model.view, revision, current, own, rowId: model.selected?.id, frame: model.frame };
        try { return await mountRows({ ...args, host: visual, marks: model.marks }); }
        catch (error) {
          if (!current() || !model.marks.length) throw error;
          const plain = node(document, "div", null, { class: "history-visual-stage", inert: "", "aria-hidden": "true" });
          visual.replaceWith(plain);
          notice.textContent = "Inline marks unavailable; showing exact saved rows and change details.";
          return mountRows({ ...args, host: plain, marks: [] });
        }
      }, () => { notice.textContent = "Shared row view unavailable; exact saved details below."; }));
    }
    onState({ ...state, rowIds: { ...state.rowIds } });
    content.append(pair);
    pending = Promise.all(mounts);
    const facts = node(document, "div", null, { class: "history-visual-facts" });
    appendFacts(document, facts, comparison, passage);
    content.append(facts);
  }
  draw();
  return { close() { try { close(); } finally { root.remove(); } }, state: () => ({ ...state, rowIds: { ...state.rowIds } }), settled: () => pending };
}
