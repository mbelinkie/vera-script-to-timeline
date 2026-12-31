import { DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE } from "../../../contracts/browser/graphic-background-effect.js";
import { graphicBackgroundControls } from "./z33-graphic-background-controls.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import { control, el, setTableCardOpen, tableCardOpenTarget } from "./z73-table-card.js";
import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { blankTable, layoutNames, pasteRefusal, pasteTable, rangeTokens, tableBasis, tableCardOpenBasis, tableCheck, tableOccurrence } from "./z73-table-model.js";
import { measureFit, renderTablePreview, settlePreview } from "./z73-table-preview.js";
import { verifyWords, wordElement } from "./narration-region.js";
import { holdSelection } from "./z22-annotations.js";
import { resolveSelection } from "./z51-selection-model.js";

const MARKS = ["data-z73-range", "data-z73-first", "data-z73-last", "data-z73-cue", "data-z73-pickable"];
const quote = text => "“" + text + "”";
const TICK = "M2 6.5l2.5 2.5 5.5-6";

// One open Table per page. The page's writer owns every save and Undo, and each save redraws the
// script, so the open panel belongs to a session that the next mount takes over.
function createSession(document, schema) {
  const view = document.defaultView, marked = new Set();
  let ctx, active = null, panel = null, shade = null, release = null, busy = false, carried = false;
  // `draft` is a table whose words changed before it was placed; `opening` a card pressed during a save.
  let draft = null, opening = null, pressed = false, held;

  const model = () => ctx.edits?.state()?.document ?? ctx.savedProject.head.document;
  const script = () => ctx.requireSlot("z20Root");
  const cardOf = id => script().querySelector(`[data-z33-card="${view.CSS.escape(id)}"]`);
  const proseOf = id => script().querySelector(`[data-prose="${view.CSS.escape(id)}"]`);
  const writable = () => !!schema && !!ctx.edits?.writable && canEditAuthoring(scriptPageRole(ctx.savedProject));

  // The script's marks are attributes on its own word nodes: nothing enters the text, its offsets or a selection.
  function clearMarks() {
    for (const node of marked) for (const name of MARKS) node.removeAttribute(name);
    marked.clear();
    for (const name of ["z73-range", "z73-picking"]) view.CSS.highlights?.delete(name);
    for (const prose of script().querySelectorAll("[data-z73-picking]")) prose.removeAttribute("data-z73-picking");
  }
  function words(state = active) {
    const row = model().activeDraft.blocks.find(block => block.id === state.rowId);
    if (!row) return [];
    if (state.overlayId) return rangeTokens(row, state.basis.event.timing);
    const range = resolveSelection(model(), state.snapshot);
    return range ? row.tokens.filter(token => token.spoken !== false && token.startOffset >= range.startOffset && token.endOffset <= range.endOffset) : [];
  }
  function mark(prose, tokens, values, open) {
    const cue = values.highlightRows.length ? values.highlightWord?.tokenId : null;
    if (open && active.picking) prose.setAttribute("data-z73-picking", "");
    for (const [index, token] of tokens.entries()) {
      const node = wordElement(prose, token.id);
      if (!node) continue;
      marked.add(node);
      node.setAttribute("data-z73-range", "");
      // A placed Table already has the script's own numbered brackets at its ends.
      if (open && !active.overlayId && index === 0) node.setAttribute("data-z73-first", "");
      if (open && !active.overlayId && index === tokens.length - 1) node.setAttribute("data-z73-last", "");
      if (token.id === cue && !(open && active.picking)) node.setAttribute("data-z73-cue", "");
      if (open && active.picking) node.setAttribute("data-z73-pickable", "");
    }
    // The tint runs through the spaces too, and adds nothing to the page.
    const ends = open && view.Highlight ? [tokens[0], tokens.at(-1)].map(token => token && wordElement(prose, token.id)) : [];
    if (ends[0] && ends[1]) {
      const range = document.createRange();
      range.setStart(ends[0], 0);
      range.setEnd(ends[1], ends[1].childNodes.length);
      view.CSS.highlights.set(active.picking ? "z73-picking" : "z73-range", new view.Highlight(range));
    }
  }
  function paintMarks() {
    clearMarks();
    const restore = holdSelection(document);
    try {
      for (const row of model().activeDraft.blocks) {
        if (row.type !== "narration" || row.state !== "active" || row.plainDirection) continue;
        const tables = (row.overlayEvents ?? []).filter(event => event.table);
        const placing = active && !active.overlayId && active.rowId === row.id;
        if (!tables.length && !placing) continue;
        const prose = proseOf(row.id);
        if (!prose || prose.textContent !== row.text) continue;
        try { verifyWords(prose, row); } catch { continue; }
        for (const event of tables) mark(prose, rangeTokens(row, event.timing), event.table.values, active?.overlayId === event.id);
        if (placing) mark(prose, words(), active.values, true);
      }
    } finally { restore(); }
  }

  /** Leave on the page, to copy, what can no longer be saved from here. */
  function keepWords(state) {
    const rows = state.overlayId ? [] : state.values.tableData.map(cells => cells.join("\t")), typed = state.typed ?? "";
    const words = [typed !== (state.basis?.event.table.values.title ?? "") && typed, ...rows].filter(Boolean);
    if (words.length) ctx.edits.retain(words.join("\n"));
  }

  function close(restore = true) {
    const state = active;
    if (!state) { releaseOverlay(document, close); return; }
    // A field with words not saved yet is saved, as leaving it would. Words already refused are left on the page instead.
    for (const input of panel?.querySelectorAll("input[data-z73-was]") ?? []) {
      if (input.value === input.dataset.z73Was) continue;
      if (input.dataset.z73Key === "title" && input.value === state.refused) keepWords(state);
      else input.dispatchEvent(new view.Event("change"));
    }
    // A pasted table closed before it was placed is there the next time. Cancel gives it up.
    if (!state.overlayId && state.values.tableData.length) { const { highlightWord: _, ...kept } = state.values; draft = kept; }
    active = null;
    panel?.remove(); shade?.remove();
    panel = shade = null;
    releaseOverlay(document, close);
    if (state.overlayId) cardOf(state.overlayId)?.removeAttribute("data-z73-selected");
    if (restore) {
      const card = state.overlayId && cardOf(state.overlayId);
      (state.overlayId ? (state.fromCard && card?.hasAttribute("data-z73-open") ? card : card?.querySelector("[data-z73-edit]")) : proseOf(state.rowId))?.focus({ preventScroll: true });
    }
    const done = release;
    release = null;
    void done?.();
    paintMarks();
  }

  function start(state, focus) {
    if (busy && state.overlayId) { opening = { rowId: state.rowId, overlayId: state.overlayId, payloadId: state.basis.event.payload.payloadId, fromCard: state.fromCard }; return false; }
    if (!writable() || busy || ctx.frame.querySelector('[data-f="float"]:not([data-z73-panel])')) return false;
    close(false);
    release = ctx.edits.holdBlurRefresh();
    active = Object.assign(state, { later: [] });
    claimOverlay(document, close);
    render(focus);
    return true;
  }
  function edit({ rowId, overlayId, payloadId, fromCard }) {
    if (!writable()) return false;
    const basis = tableCardOpenBasis(model(), { rowId, overlayId, payloadId }, schema);
    if (!basis) return false;
    return start({ rowId, overlayId, fromCard, basis, values: structuredClone(basis.event.table.values) }, "heading");
  }
  // A new Table starts with its background blurred, at the project's starting amounts. Read as the panel opens, so placing rarely waits.
  async function startingBackground() {
    const setting = ctx.savedProject.projectSettings?.graphicBackground;
    if (["idle", "ready", "unavailable"].includes(setting?.state().phase)) await setting.reload();
    return { enabled: true, ...(setting?.state().current?.value ?? DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE) };
  }
  function begin(snapshot) {
    if (!schema || !resolveSelection(model(), snapshot)) return false;
    return start({ rowId: snapshot.rowId, snapshot: structuredClone(snapshot), draftId: model().activeDraft.id, values: draft ?? blankTable(schema),
      background: startingBackground() }, "heading") && !(draft = null);
  }

  /** Take the saved version (this edit, or an Undo). False once the Table is gone. */
  function refresh(state) {
    const found = tableOccurrence(model(), state.rowId, state.overlayId);
    if (!found) return false;
    state.basis = tableBasis(model(), state.rowId, state.overlayId);
    // Changes still waiting their turn stay shown, so the next one builds on them.
    if (!state.later?.length) state.values = structuredClone(found.event.table.values);
    return true;
  }

  // One change at a time. A change made while another is saving waits for it, and is applied to the result.
  async function save(state, build, label) {
    if (busy) { state.later.push([build, label]); return; }
    if (!writable()) return;
    const intent = build(state);
    if (!intent) {
      const next = state.later.shift();
      if (next) await save(state, ...next);
      return;
    }
    busy = true;
    const result = await ctx.edits.panel(state.rowId, { kind: "table_intent", intent, schema }, label,
      { selector: `[data-z33-card="${view.CSS.escape(state.overlayId)}"] button` }).catch(() => ({ ok: false }));
    busy = false;
    const present = refresh(state), refused = !result.ok && !result.committed;
    if (state.typed === state.values.title) state.typed = undefined;
    // A title that couldn't be saved stays in its field. It is tried again only once it is changed again.
    else if (refused) state.refused = state.typed;
    if (active !== state && refused) {
      // It closed while its last change was being saved: bring it back, saying so, with the title that was typed.
      state.later = [];
      if (present && !active && writable()) {
        const writing = document.activeElement?.closest?.("[data-prose]");
        if (start({ rowId: state.rowId, overlayId: state.overlayId, fromCard: state.fromCard, basis: state.basis, values: state.values, typed: state.typed, refused: state.typed }, writing ? undefined : "heading")) {
          active.message = result.message || "The Table could not be saved.";
          render();
        } else keepWords(state);
      } else keepWords(state);
      return;
    }
    if (active === state) {
      if (!present) { close(); return; }
      if (refused) state.message = result.message || "The Table could not be saved.";
      render();
    }
    const next = present && state.later.shift();
    if (next) { await save(state, ...next); return; }
    const card = opening;
    opening = null;
    if (card && !active) edit(card);
  }

  /** Change some values: in the draft before placing, or as one saved Undo step after. */
  function change(changes, label) {
    const state = active, apply = values => {
      const next = { ...values, ...changes };
      for (const [name, value] of Object.entries(changes)) if (value === undefined) delete next[name];
      return next;
    };
    const values = apply(state.values);
    if (JSON.stringify(values) === JSON.stringify(state.values)) return;
    const check = values.tableData.length ? tableCheck(values, schema) : { ok: true };
    state.message = check.ok ? "" : check.message.replace(/ Nothing was changed\.$/u, "");
    if (!check.ok) { render(); return; }
    state.values = values;
    render();
    if (state.overlayId) void save(state, now => {
      const saved = now.basis.event.table.values, wanted = apply(saved);
      return JSON.stringify(wanted) === JSON.stringify(saved) ? null : { type: "fields", basis: now.basis, values: wanted };
    }, label);
  }
  function highlight(edit, label) {
    const state = active;
    state.picking = false;
    state.message = "";
    if (edit.kind === "set_rows") state.values = { ...state.values, highlightRows: edit.rows };
    else {
      const row = model().activeDraft.blocks.find(block => block.id === state.rowId), token = row?.tokens.find(item => item.id === edit.tokenId);
      const { highlightWord: _, ...rest } = state.values;
      state.values = token ? { ...rest, highlightWord: { blockId: row.id, tokenId: token.id, quotedWord: token.value, affinity: "before", anchorVersion: row.version } } : rest;
    }
    render();
    if (state.overlayId) void save(state, now => ({ type: "highlight", basis: now.basis, edit }), label);
  }
  function toggle(row, on) {
    const rows = new Set(active.values.highlightRows);
    if (on) rows.add(row); else rows.delete(row);
    highlight({ kind: "set_rows", rows: [...rows].sort((a, b) => a - b) }, (on ? "Highlight row " : "Clear highlight on row ") + row);
  }
  function pick(tokenId) {
    highlight({ kind: "set_word", tokenId }, "Set highlight word");
    render("pick");
  }

  function paste(text) {
    const result = pasteTable(text, active.values, schema);
    if (!result.ok) { active.refusal = pasteRefusal(text, schema, result.message); render("paste-here"); return; }
    active.refusal = null;
    active.pasting = false;
    active.pasted = true;
    change({ ...result.values, columnWidths: result.values.columnWidths }, "Replace Table data");
    render("paste");
  }
  // The button reads the clipboard where the browser allows it; ⌘V always works.
  async function askPaste() {
    const state = active;
    state.pasting = true;
    render("paste-here");
    let text;
    try { text = await view.navigator.clipboard.readText(); } catch { return; }
    if (active === state && text) paste(text);
  }

  async function place() {
    const state = active, range = words();
    if (busy) return;
    if (!range.length) {
      const { highlightWord: _, ...kept } = state.values;
      draft = kept;
      state.message = "These words changed after you chose them. Close this, select the words again and choose EV24 Table. Your table will still be here.";
      render();
      return;
    }
    busy = true;
    state.message = "";
    render();
    const backgroundEffect = await state.background;
    const result = await ctx.edits.panel(state.rowId, { kind: "table_intent", schema,
      intent: { type: "place", snapshot: state.snapshot, draftId: state.draftId, values: state.values, backgroundEffect } }, "Place Table",
    { selector: `[data-prose="${view.CSS.escape(state.rowId)}"]` },
      "Placed on " + quote(range.length > 3 ? range.slice(0, 2).map(word => word.value).join(" ") + " … " + range.at(-1).value : range.map(word => word.value).join(" ")) + " · EV24 Table revision 1")
      .catch(() => ({ ok: false }));
    busy = false;
    // Once it is in the script, a late confirmation is the save status's to report. Placing again would put it in twice.
    if (!result.ok && !result.committed) {
      if (active !== state && (active || !ctx.edits.writable)) { keepWords(state); return; }
      if (active !== state) start(state, "heading");
      active.message = result.message || "The Table could not be placed.";
      render();
      return;
    }
    draft = null;
    if (active !== state) return;
    close(false);
    draft = null;
    cardOf(result.overlayId)?.querySelector("button")?.focus({ preventScroll: true });
  }
  function remove() {
    const state = active;
    void save(state, now => ({ type: "delete", basis: now.basis }), "Delete Table");
  }

  const text = (className, value) => el(document, "span", className, value);
  const button = (label, act, key, options = {}) => {
    const node = control(document, label, act, key, options.disabled);
    node.className = options.className ?? "z73-button";
    if (options.name) node.setAttribute("aria-label", options.name);
    if (options.title) node.title = options.title;
    if (options.pressed !== undefined) node.setAttribute("aria-pressed", String(options.pressed));
    return node;
  };
  const row = (className, ...children) => { const node = el(document, "div", className); node.append(...children); return node; };
  function field(type, key, value, act) {
    const node = el(document, "input", "z73-input");
    node.type = type;
    node.dataset.z73Key = key;
    const mine = () => active && panel?.contains(node);
    if (type === "checkbox") {
      node.className = "";
      node.checked = value;
      node.addEventListener("change", () => { if (mine()) act(node.checked); });
      return node;
    }
    node.value = node.dataset.z73Was = String(value);
    // Leaving the field counts too: a redraw while someone types gives them a new field with the same words.
    const commit = () => { if (mine() && node.value !== node.dataset.z73Was && !(key === "title" && node.value === active.refused)) act(type === "number" ? node.valueAsNumber : node.value); };
    node.addEventListener("change", commit);
    node.addEventListener("blur", commit);
    return node;
  }

  function layoutButtons() {
    const { values } = active, group = el(document, "div", "z73-segments");
    for (const [id, label] of Object.entries(layoutNames)) {
      const possible = tableCheck({ ...values, layout: id }, schema);
      group.append(button(label, () => change({ layout: id }, "Table layout: " + label), "layout-" + id,
        { className: "", disabled: !possible.ok, pressed: values.layout === id, title: possible.ok ? "" : possible.message.replace(/ Nothing was changed\.$/u, "") }));
    }
    return group;
  }
  function layoutNote(layout) {
    const { tableData } = active.values, rows = tableData.length - 1, columns = tableData[0].length, { single, twoGroups } = schema.limits;
    if (layout === "two_groups") return "Two Groups: " + (rows > single.maxRows ? rows + " rows won’t fit one table (" + single.maxRows + "). Reads" : "reads") + " down the left, then the right.";
    return "Single Table." + (columns < twoGroups.minColumns || columns > twoGroups.maxColumns ? " Two Groups needs " + twoGroups.minColumns + " or " + twoGroups.maxColumns + " columns." : "");
  }
  function sizing() {
    const { values } = active, size = field("number", "size", values.tableTextSize, value => change({ tableTextSize: value }, "Table text size"));
    size.min = "1";
    size.setAttribute("aria-label", "Table text size");
    size.classList.add("z73-size");
    const shrink = el(document, "label", "z73-shrink");
    shrink.append(field("checkbox", "shrink", values.shrinkToFit, value => change({ shrinkToFit: value }, "Shrink to fit")), "Shrink to fit");
    return [size, shrink];
  }
  function fitText() {
    const { fit } = active;
    if (fit && !fit.ok) return text("z73-unfit", "Doesn’t fit at " + fit.size);
    const node = el(document, "span", "z73-fit"), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    for (const [name, value] of Object.entries({ width: 12, height: 12, viewBox: "0 0 12 12", "aria-hidden": "true" })) svg.setAttribute(name, value);
    for (const [name, value] of Object.entries({ d: TICK, fill: "none", stroke: "#9fd8b8", "stroke-width": "1.8" })) path.setAttribute(name, value);
    svg.append(path);
    node.append(svg, "Fits at size " + (fit?.size ?? active.values.tableTextSize));
    return node;
  }
  function advanced() {
    const state = active, { values } = state, columns = values.tableData[0].length, node = el(document, "details", "z73-advanced");
    node.open = !!state.advanced;
    node.append(el(document, "summary", "", "Advanced · column widths"));
    node.addEventListener("toggle", () => {
      if (node.open === !!state.advanced) return;
      state.advanced = node.open;
      if (active === state) render();
    });
    if (!state.advanced) return node;
    const widths = values.columnWidths ?? Array(columns).fill(1), fields = el(document, "div", "z73-widths");
    widths.forEach((width, index) => {
      const input = field("number", "width-" + index, width, value => change({ columnWidths: widths.with(index, value) }, "Table column widths"));
      input.min = "0.01"; input.step = "any";
      const label = el(document, "label", "", values.tableData[0][index] || "Column " + (index + 1));
      label.append(input);
      fields.append(label);
    });
    fields.append(button("Reset widths", () => change({ columnWidths: undefined }, "Reset Table column widths"), "reset-widths", { disabled: !values.columnWidths }));
    node.append(fields);
    return node;
  }
  const highlighted = () => {
    const rows = active.values.highlightRows;
    return rows.length ? text("z73-label", "Highlighted: " + (rows.length === 1 ? "row " : "rows ") + rows.join(", ")) : text("z73-label z73-quiet", "No rows highlighted");
  };
  function chip() {
    const node = text("z73-word", "◆ " + active.values.highlightWord.quotedWord);
    if (!active.values.highlightRows.length) node.dataset.dormant = "true";
    return node;
  }
  function highlightRow() {
    const state = active, { highlightRows, highlightWord } = state.values, range = words(), line = row("z73-row z73-wrap", highlighted(), text("z73-grow", ""));
    if (state.picking) {
      line.append(button("Picking a word…", () => {}, "pick", { className: "z73-button z73-picking", pressed: true }),
        button("Cancel", () => { state.picking = false; render("pick"); }, "cancel-pick"));
      // The keyboard's way to the same words: shown while it is in use.
      const choices = row("z73-choices", ...range.map(token => button(token.value, () => pick(token.id), "word-" + token.id)));
      choices.setAttribute("role", "group");
      choices.setAttribute("aria-label", "Words the highlight can start at");
      return row("z73-highlight", line, text("z73-note", "Click a word between the │ … │ marks in the script. Words outside the table’s range can’t be picked. Esc cancels."), choices);
    }
    const none = !highlightRows.length;
    if (highlightWord) line.append(chip());
    line.append(button(highlightWord ? "Change word" : "◆ Set highlight word", () => { state.picking = true; render("pick"); }, "pick",
      { disabled: none || !range.length, className: "z73-button" + (highlightWord ? "" : " z73-set") }));
    if (highlightWord) line.append(button("✕", () => highlight({ kind: "clear_word" }, "Clear highlight word"), "clear-word",
      { disabled: none, className: "z73-button z73-clear", name: "Clear highlight word", title: none ? "" : "Clear the word: rows stay lit for the whole table" }));
    return row("z73-highlight", line, text("z73-note", highlightWord
      ? none ? quote(highlightWord.quotedWord) + " is kept, and its marker is off the script. Tick a row and it comes back."
        : "Rows light up at " + quote(highlightWord.quotedWord) + ". Before that, no highlight."
      : "No word set, so highlights show for the whole table."));
  }
  function misfit() {
    const { fit } = active, node = row("z73-misfit");
    node.setAttribute("role", "alert");
    node.append(text("z73-grow", (fit.tall ? "The table is too tall for the frame at size " : quote(fit.text) + " is too wide for its column at size ") + fit.size + ". " +
      (fit.shrunk > 0 ? "Shrink to fit brings the table down to " + fit.shrunk + " (titles stay full size), or " : "") +
      (fit.tall ? "use fewer rows" : "shorten the cell in your sheet") + " and paste again."));
    if (fit.shrunk > 0) node.append(button("Turn on Shrink to fit", () => change({ shrinkToFit: true }, "Shrink to fit"), "fit-shrink"));
    return node;
  }
  function pasteHere() {
    const zone = el(document, "div", "z73-paste-here"), mac = /Mac/u.test(view.navigator.platform);
    zone.dataset.z73Key = "paste-here";
    // Editable only so that every browser delivers a paste to it; nothing can be typed there.
    zone.contentEditable = "true";
    zone.setAttribute("role", "textbox");
    zone.setAttribute("aria-label", "Paste a table here");
    zone.append("Copy a range in Google Sheets or Excel, headers included,", el(document, "br"), "then paste here (" + (mac ? "⌘V" : "Ctrl+V") + ").");
    zone.addEventListener("beforeinput", event => event.preventDefault());
    return zone;
  }
  function refusal() {
    const { title, lines } = active.refusal, node = row("z73-refusal", el(document, "strong", "", title), ...lines.map(line => text("", line)));
    node.setAttribute("role", "alert");
    return node;
  }

  function header(title, closeLabel, act, note) {
    const heading = el(document, "h3", "", title), node = row("z73-header", heading);
    heading.tabIndex = -1;
    heading.dataset.z73Key = "heading";
    if (note) node.append(text("z73-note", note));
    node.append(button("✕", act, "close", { className: "z73-close", name: closeLabel }));
    node.lastChild.setAttribute("data-f", "fclose");
    return node;
  }

  function buildFull(check) {
    const state = active, body = el(document, "div", "z73-body z73-full");
    const drawn = renderTablePreview(document, state.values, check.layout, ctx.viewport(), toggle, null);
    const rule = () => text("z73-rule", "");
    const formatting = row("z73-formatting", text("z73-label", "Layout"), layoutButtons(), rule(), text("z73-label", "Text size"), ...sizing(), fitText(), rule(), advanced());
    formatting.setAttribute("role", "group");
    formatting.setAttribute("aria-label", "Formatting");
    body.append(drawn.wrap, formatting);
    const footer = row("z73-footer z73-full-footer", highlighted());
    if (state.values.highlightWord) footer.append(chip());
    footer.append(button(state.values.highlightWord ? "Change word" : "◆ Set highlight word", () => { state.expanded = false; state.picking = true; render("pick"); }, "pick",
      { disabled: !state.values.highlightRows.length || !words().length }),
    text("z73-note z73-grow", "Change word takes you to the script. Preview only: the real frame comes from Resolve at build."),
    button("Back to fields", collapse, "collapse"));
    return { drawn, nodes: [header("EV24 Table · preview", "Close preview", collapse, "Changes show here and on the card as you make them. Esc or ✕ goes back."), body, footer] };
  }
  function collapse() { active.expanded = false; render("expand"); }

  function buildFields(check) {
    const state = active, { values } = state, body = el(document, "div", "z73-body"), rows = Math.max(0, values.tableData.length - 1), columns = values.tableData[0]?.length ?? 0;
    const heading = (state.overlayId ? "" : "New table · ") + "EV24 Table · fields";
    // S17's compact pick: only the picking row, under the words, so none of them is covered.
    if (state.picking && ctx.viewport() === "1024x768") { body.append(highlightRow()); return { nodes: [header(heading, "Close", () => close()), body] }; }
    const range = words();
    const title = el(document, "label", "z73-title", "Title "), titleInput = field("text", "title", values.title, value => change({ title: value }, "Table title"));
    // The preview follows the typing; the title is saved on leaving the field.
    if (state.typed !== undefined) titleInput.value = state.typed;
    titleInput.addEventListener("input", () => { state.typed = titleInput.value; state.refused = undefined; const shown = panel.querySelector(".z73-plate-title"); if (shown) shown.textContent = titleInput.value; if (!state.overlayId) state.values = { ...state.values, title: titleInput.value }; });
    title.append(titleInput);
    const size = rows + (rows === 1 ? " row × " : " rows × ") + columns + (columns === 1 ? " column" : " columns");
    const data = row("z73-row", text("z73-label", "Table data"), !rows ? text("z73-grow z73-data z73-quiet", "No table data yet")
      : state.pasted ? text("z73-grow z73-data z73-good", "Pasted " + size + " · headers from the first row") : text("z73-grow z73-data", size),
    button(!rows ? "Paste" : state.overlayId ? "Replace data" : "Paste again", () => void askPaste(), "paste"));
    if (state.overlayId) data.append(button("Delete table", remove, "delete"));
    else if (rows) data.append(button("Clear", () => { state.pasted = false; state.refusal = null; change({ tableData: [], highlightRows: [], highlightWord: undefined, columnWidths: undefined }, "Clear Table"); render("paste-here"); }, "clear"));
    body.append(row("z73-over", text("z73-words", range.length ? "Over " + quote(range.map(word => word.value).join(" ")) : "The words this Table was over have changed"), text("z73-pin", "EV24 Table · revision 1 · pinned")), title, data);
    if (state.refusal) body.append(refusal());
    if (!rows || state.pasting) body.append(pasteHere());
    let drawn;
    if (rows && check.ok) {
      drawn = renderTablePreview(document, values, check.layout, "panel", toggle, () => { state.expanded = true; render("close"); });
      const settings = el(document, "div", "z73-settings");
      settings.append(text("z73-label", "Layout"), row("z73-row z73-layout", layoutButtons(), text("z73-note", layoutNote(check.layout))),
        text("z73-label", "Text size"), row("z73-row z73-sizing", ...sizing(), text("z73-grow", ""), fitText()));
      body.append(drawn.wrap, state.fit && !state.fit.ok ? misfit() : highlightRow(), settings, advanced());
    }
    if (state.overlayId) {
      const effect = state.basis.event.backgroundEffect ?? null;
      const controls = graphicBackgroundControls(document, effect, async value => {
        controls.update(value, false);
        const basis = { ...state.basis, eventId: state.overlayId };
        const result = await ctx.edits.panel(state.rowId, { kind: "graphic_background_intent",
          intent: { basis, was: effect, value } }, "Edit graphic background",
          { selector: `[data-z33-card="${view.CSS.escape(state.overlayId)}"] button` }).catch(() => ({ ok: false }));
        if (active === state && refresh(state)) {
          if (!result.ok && !result.committed) state.message = result.message || "The graphic background could not be saved.";
          render();
        }
      }, writable() && !busy);
      body.append(controls.node);
    }
    if (state.message) {
      const alert = row("z73-refusal", text("", state.message));
      alert.setAttribute("role", "alert");
      body.append(alert);
    }
    const unfit = !rows ? "Paste table data to place it." : !check.ok ? "Fix the table to place it." : state.fit && !state.fit.ok ? "Fix the fit to place it." : "";
    const footer = state.overlayId ? el(document, "div", "z73-footer z73-note", "Changes apply as you make them. Each one is a single Undo.")
      : row("z73-footer", text("z73-note z73-grow", unfit || "Places the table over the selected words. One Undo."), button("Cancel", () => { close(); draft = null; }, "cancel"),
        button("Place table", () => void place(), "place", { className: "z73-place", disabled: !!unfit || busy }));
    return { drawn, nodes: [header(heading, "Close", () => close()), body, footer] };
  }

  function position() {
    Object.assign(panel.style, { left: "", top: "", right: "" });
    if (active.expanded || !active.picking || ctx.viewport() !== "1024x768") return;
    const last = [...marked].filter(node => node.hasAttribute("data-z73-pickable")).at(-1), prose = proseOf(active.rowId);
    if (!last || !prose) return;
    const frame = ctx.frame.getBoundingClientRect(), bottom = [...last.getClientRects()].at(-1).bottom - frame.top;
    const left = prose.getBoundingClientRect().left + parseFloat(view.getComputedStyle(prose).paddingLeft) - frame.left;
    Object.assign(panel.style, { right: "auto", left: Math.max(12, Math.min(left, frame.width - panel.offsetWidth - 12)) + "px",
      top: Math.max(76, Math.min(bottom + 8, frame.height - panel.offsetHeight - 12)) + "px" });
  }

  function render(key) {
    const state = active;
    if (!state) return;
    // A press that began on this panel's controls finishes on them before they are drawn again.
    if (pressed && panel) { held = { key: key ?? held?.key }; return; }
    const at = document.activeElement, before = panel?.contains(at) && at.dataset.z73Key
      ? { key: at.dataset.z73Key, value: at.type === "text" || at.type === "number" ? at.value : null, was: at.dataset.z73Was, range: at.type === "text" ? [at.selectionStart, at.selectionEnd] : null } : null;
    const scroll = panel?.querySelector(".z73-body")?.scrollTop ?? 0;
    const check = tableCheck(state.values, schema), full = !!state.expanded && check.ok && state.values.tableData.length > 1;
    state.fit = check.ok && state.values.tableData.length > 1 ? measureFit(document, ctx.frame, state.values, check.layout) : null;
    const { drawn, nodes } = full ? buildFull(check) : buildFields(check);
    const next = el(document, "div", "z73-panel");
    for (const [name, value] of Object.entries({ "data-z73-panel": "", "data-f": "float", role: "dialog", "data-expanded": String(full), "data-picking": String(!!state.picking),
      "data-layout": check.ok ? check.layout : "none", "aria-label": full ? "Table preview, full size" : (state.overlayId ? "" : "New table · ") + "EV24 Table · fields" })) next.setAttribute(name, value);
    next.append(...nodes);
    // While it is being placed, nothing in it can change under it.
    if (busy && !state.overlayId) next.querySelector(".z73-body").inert = true;
    next.addEventListener("pointerdown", () => { pressed = true; });
    // Tab leaves a changed field for the next control; that control has to be there to take the focus.
    next.addEventListener("keydown", event => { if (event.key === "Tab") { pressed = true; view.setTimeout(flush); } });
    next.addEventListener("paste", event => {
      const target = event.target.closest?.("input");
      if (target || !event.clipboardData || state.expanded) return;
      event.preventDefault();
      paste(event.clipboardData.getData("text/plain"));
    });
    const previous = panel;
    panel = next;
    if (previous) previous.replaceWith(next); else ctx.frame.append(next);
    if (full && !shade) { shade = el(document, "div", "z73-shade"); shade.addEventListener("click", () => collapse()); next.before(shade); }
    if (!full) { shade?.remove(); shade = null; }
    if (state.overlayId) cardOf(state.overlayId)?.setAttribute("data-z73-selected", "");
    paintMarks();
    position();
    next.querySelector(".z73-body").scrollTop = scroll;
    const focus = key ?? before?.key, target = focus && next.querySelector(`[data-z73-key="${view.CSS.escape(focus)}"]`);
    if (target) {
      // Words typed since the last save stay as typed.
      if (!key && before.value !== null && before.value !== before.was) target.value = before.value;
      target.focus({ preventScroll: true });
      if (!key && before.range) target.setSelectionRange(...before.range);
    } else if (before || key) next.querySelector("button").focus({ preventScroll: true });
    if (drawn) settlePreview(drawn, state.fit);
  }

  // A press ends with its click, once the control has acted on it, or without one when it ended elsewhere.
  const flush = () => {
    if (!pressed) return;
    pressed = false;
    const waiting = held;
    held = undefined;
    if (waiting && active) render(waiting.key);
  };
  // A checkbox reports its change only after its click.
  const clicked = event => { if (event.target.type === "checkbox") view.setTimeout(flush); else flush(); };
  const released = () => { if (pressed) view.setTimeout(flush, 50); };

  function keydown(event) {
    if (!active || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    // In the script's own text, Escape is the script's.
    if (!active.picking && !active.expanded && event.target.closest?.("[data-prose]")) return;
    event.preventDefault(); event.stopPropagation();
    if (active.picking) { active.picking = false; render("pick"); } else if (active.expanded) collapse(); else close();
  }
  // While picking, a press in the script chooses a word and moves nothing else.
  function pickAt(event) {
    if (!active?.picking) return;
    const prose = event.target.closest?.("[data-prose]");
    if (!prose) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.type !== "click" || prose.getAttribute("data-prose") !== active.rowId) return;
    const token = words().find(item => wordElement(prose, item.id)?.contains(event.target));
    if (token) pick(token.id);
  }
  function opened(event) {
    if (!writable()) return;
    const target = tableCardOpenTarget(event, script());
    if (!target) return;
    if (event.type === "keydown") {
      event.preventDefault();
      if (event.repeat) return;
    }
    edit(target);
  }

  function mount(next) {
    ctx = next;
    carried = false;
    // Saved Tables are marked in the script for readers too; only a writer's page can open one.
    if (writable()) {
      const cards = [...script().querySelectorAll("[data-z73-row]")];
      const updateCards = () => { for (const card of cards) setTableCardOpen(card, writable()); };
      updateCards();
      const listen = [["pointerup", released, true], ["pointercancel", released, true], ["click", opened, false], ["keydown", opened, false], ["click", clicked, false], ["keydown", keydown, true], ["pointerdown", pickAt, true], ["mousedown", pickAt, true], ["click", pickAt, true]];
      for (const [type, act, capture] of listen) document.addEventListener(type, act, capture);
      ctx.defer(() => { for (const [type, act, capture] of listen) document.removeEventListener(type, act, capture); for (const card of cards) setTableCardOpen(card, false); });
      ctx.defer(ctx.edits.subscribe(() => { updateCards(); if (!active || writable()) return; keepWords(active); close(false); }));
      ctx.onResize(() => { if (active) { render(); } });
      ctx.slots.set("tablePanel", { begin });
      ctx.defer(() => ctx.slots.delete("tablePanel"));
    }
    ctx.defer(() => { if (!carried) { close(false); clearMarks(); } });
    if (active && !writable()) { keepWords(active); close(false); }
    if (active?.overlayId && !busy && !refresh(active)) close(false);
    if (active) render(); else paintMarks();
  }
  return { mount, close, carry() { carried = true; return this; } };
}

export function mountTablePanel(ctx, schema, kept) {
  const session = kept ?? createSession(ctx.document, schema);
  session.mount(ctx);
  return session;
}
