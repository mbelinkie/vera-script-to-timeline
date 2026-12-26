import { createFloatingShell } from "./z70-floating-shell.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import { el } from "./z73-table-card.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";
import { blankTable, layoutNames, pasteTable, rangeTokens,
  tableBasis, tableCheck, tableGroups, tableOccurrence } from "./z73-table-model.js";
import { verifyWords, wordElement } from "./narration-region.js";
import { holdSelection } from "./z22-annotations.js";
import { resolveSelection } from "./z51-selection-model.js";

function control(document, label, action, key, disabled = false) {
  const button = el(document, "button", "", label);
  button.type = "button";
  button.disabled = disabled;
  if (key) button.dataset.z73Key = key;
  button.addEventListener("click", action);
  return button;
}
function field(document, name, input, className = "z73-field") {
  const label = el(document, "label", className, name);
  label.append(input);
  return label;
}
function input(document, type, value, key, change) {
  const node = el(document, "input");
  node.type = type;
  node.dataset.z73Key = key;
  if (type === "checkbox") node.checked = value;
  else node.value = value;
  node.addEventListener("change", () => change(type === "checkbox" ? node.checked : type === "number" ? node.valueAsNumber : node.value));
  return node;
}
export function renderTablePreview(document, values, layout, expanded, toggle, expand) {
  const wrap = el(document, "div", "z73-preview-wrap");
  const caption = el(document, "div", "z73-preview-caption");
  caption.append(el(document, "span", "", "Highlight"), el(document, "span", "", "Preview · what the graphic shows"), el(document, "span"));
  const scene = el(document, "div", "z73-scene");
  const button = control(document, expanded ? "⤡ Collapse" : "⤢ Expand", expand, "expand");
  button.className = "z73-expand";
  button.setAttribute("aria-label", expanded ? "Collapse preview" : "Expand preview");
  const plate = el(document, "div", "z73-plate");
  const title = el(document, "div", "z73-preview-title", values.title);
  const groups = el(document, "div", "z73-groups");
  const split = layout === "two_groups";
  groups.dataset.groups = split ? "2" : "1";
  for (const [index, group] of tableGroups(values, layout).entries()) {
    const area = el(document, "div", "z73-group");
    area.dataset.group = String(index);
    const table = el(document, "table", "z73-grid");
    const cols = el(document, "colgroup");
    const widths = values.columnWidths ?? group.header.map(() => 1);
    const total = widths.reduce((a, b) => a + b, 0);
    for (const width of widths) {
      const col = el(document, "col");
      col.style.width = 100 * width / total + "%";
      cols.append(col);
    }
    const head = el(document, "thead"), header = el(document, "tr");
    for (const cell of group.header) {
      const th = el(document, "th");
      th.append(el(document, "span", "z73-cell", cell));
      header.append(th);
    }
    head.append(header);
    const body = el(document, "tbody");
    const checks = el(document, "div", "z73-checks");
    for (const { cells, index: rowNumber } of group.body) {
      const tr = el(document, "tr");
      const checked = values.highlightRows.includes(rowNumber);
      if (checked) tr.dataset.highlighted = "true";
      for (const cell of cells) {
        const td = el(document, "td");
        td.append(el(document, "span", "z73-cell", cell));
        tr.append(td);
      }
      body.append(tr);
      const checkbox = input(document, "checkbox", checked, "row-" + rowNumber, value => toggle(rowNumber, value));
      checkbox.setAttribute("aria-label", "Highlight row " + rowNumber);
      checks.append(field(document, String(rowNumber), checkbox, "z73-check"));
    }
    table.append(cols, head, body);
    area.append(table, checks);
    groups.append(area);
  }
  plate.append(title, groups);
  scene.append(button, plate);
  wrap.append(caption, scene);
  return { wrap, scene, groups };
}

// The preview measures its own rendered cells, not a hard-coded fixture or
// an invented Resolve timing/fit result. Keep the title at its template size.
function fitPreview(view, values, status) {
  const { scene, groups } = view;
  const cells = [...groups.querySelectorAll(".z73-cell")];
  if (!cells.length || !scene.isConnected) return;
  const available = size => {
    groups.style.setProperty("--z73-text-size", String(size / 60));
    return cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1);
  };
  const size = values.tableTextSize;
  let fitted = size;
  if (!available(size)) {
    if (values.shrinkToFit) {
      let lo = Math.min(1, size), hi = size;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (available(mid)) lo = mid; else hi = mid;
      }
      fitted = Math.min(size, Math.floor(lo * 10) / 10);
    }
    if (!values.shrinkToFit || !available(fitted)) {
      status.textContent = "Text does not fit in the preview";
      status.dataset.warning = "true";
      available(fitted);
      return;
    }
  }
  status.textContent = fitted < size ? "Preview fits at size " + fitted : "Preview fits at size " + size;
  delete status.dataset.warning;
}

export function mountTablePanel(ctx, schema = pinnedTableSchema) {
  const { document, frame, edits } = ctx;
  let active = null, panel = null, release = null, disposed = false, pending = false;
  let shellReady = false, ready = Promise.resolve();
  const root = ctx.requireSlot("z20Root");
  // Paint only the real saved word nodes; pseudo-elements do not contaminate
  // contenteditable text, UTF-16 offsets, selection or the saved model.
  const marks = new Set();
  function clearMarks() {
    for (const node of marks) {
      for (const key of ["data-z73-range", "data-z73-first", "data-z73-last", "data-z73-cue", "data-z73-pickable"])
        node.removeAttribute(key);
    }
    marks.clear();
  }
  function paintMarks() {
    clearMarks();
    const restore = holdSelection(document);
    try {
      for (const row of model().activeDraft.blocks) {
        if (row.type !== "narration" || row.state !== "active" || row.plainDirection) continue;
        const prose = root.querySelector('[data-prose="' + CSS.escape(row.id) + '"]');
        if (!prose || prose.textContent !== row.text) continue;
        try { verifyWords(prose, row); } catch { continue; }
        const events = (row.overlayEvents ?? []).filter(event => event.table);
        for (const event of events) {
          const tokens = rangeTokens(row, event.timing);
          const cue = event.table.values.highlightRows.length ? event.table.values.highlightWord?.tokenId : null;
          mark(prose, tokens, cue, active?.overlayId === event.id && active.picking);
        }
        if (active?.rowId === row.id && !active.overlayId) {
          const tokens = pickWords(active);
          const cue = active.values.highlightRows.length ? active.values.highlightWord?.tokenId : null;
          mark(prose, tokens, cue, active.picking);
        }
      }
    } finally { restore(); }
  }
  function mark(prose, tokens, cue, picking) {
    for (const [i, token] of tokens.entries()) {
      const node = wordElement(prose, token.id);
      if (!node) continue;
      marks.add(node);
      node.setAttribute("data-z73-range", "");
      if (i === 0) node.setAttribute("data-z73-first", "");
      if (i === tokens.length - 1) node.setAttribute("data-z73-last", "");
      if (token.id === cue) node.setAttribute("data-z73-cue", "");
      if (picking) node.setAttribute("data-z73-pickable", "");
    }
  }
  const model = () => edits?.state()?.document ?? ctx.savedProject.head.document;
  const card = (rowId, overlayId) => document.querySelector('[data-z73-row="' + CSS.escape(rowId) + '"][data-slot="' + CSS.escape(overlayId) + '"]');
  const focusCard = (rowId, overlayId) => card(rowId, overlayId)?.querySelector("button")?.focus({ preventScroll: true });
  const close = (restore = true) => {
    const previous = active;
    active = null;
    releaseOverlay(document, close);
    panel?.remove(); panel = null;
    if (previous?.overlayId) {
      const previousCard = card(previous.rowId, previous.overlayId);
      previousCard?.removeAttribute("data-z73-selected");
      if (restore) focusCard(previous.rowId, previous.overlayId);
    } else if (restore && previous) document.querySelector('[data-prose="' + CSS.escape(previous.rowId) + '"]')?.focus({ preventScroll: true });
    const done = release; release = null; void done?.();
    if (!disposed) paintMarks();
  };
  const start = state => {
    if (!schema || !edits?.writable || disposed || pending ||
        frame.querySelector('[data-f="float"]:not([data-z73-panel])')) return false;
    close(false);
    release = edits.holdBlurRefresh();
    active = state;
    claimOverlay(document, close);
    if (shellReady) render(state.focus ?? "title");
    else ready = ctx.loadBaseFiles(["z70-floating-shell.generated.css", "z70-dark-panel.css"]).then(() => {
      shellReady = true;
      if (!disposed && active === state) render(state.focus ?? "title");
    }, () => {
      if (!disposed && active === state) {
        close(false);
        const status = document.getElementById("next-status");
        if (status) status.textContent = "Table fields could not be loaded. Try opening the Table again.";
      }
    });
    return true;
  };
  const edit = (rowId, overlayId) => {
    const basis = tableBasis(model(), rowId, overlayId);
    if (!basis || basis.event.table.templateRevision !== schema?.revision) return false;
    return start({ rowId, overlayId, basis, values: structuredClone(basis.event.table.values) });
  };
  const begin = snapshot => {
    if (!schema || !resolveSelection(model(), snapshot)) return false;
    return start({ rowId: snapshot.rowId, snapshot: structuredClone(snapshot), draftId: model().activeDraft.id, values: blankTable(schema) });
  };
  const issue = message => {
    if (!active) return;
    active.message = message;
    render(active.focus);
  };
  async function save(intent, label, key) {
    if (!active || pending || !edits?.writable) return;
    const state = active;
    pending = true;
    state.focus = key;
    panel?.setAttribute("aria-busy", "true");
    const focus = state.overlayId && intent.type !== "delete" ? { selector: '[data-z73-key="' + key + '"]' }
      : { rowId: state.rowId, offset: state.snapshot?.endOffset ?? 0 };
    try {
      const result = await edits.table(state.rowId, intent, schema, label, focus, () => {
        if (active !== state) return;
        if (intent.type === "place" || intent.type === "delete") close(false);
        else { state.message = ""; state.picking = false; }
      });
      if (!disposed && active === state && !result.ok) issue(result.message || "The Table could not be saved.");
    } finally {
      pending = false;
      panel?.removeAttribute("aria-busy");
    }
  }
  function fields(values, key, label = "Edit Table") {
    if (!active || pending) return;
    const check = tableCheck(values, schema);
    if (!check.ok && (active.overlayId || values.tableData.length)) return issue(check.message);
    if (!active.overlayId) { active.values = values; active.message = ""; render(key); return; }
    void save({ type: "fields", basis: active.basis, values }, label, key);
  }
  function setField(name, value, key) {
    if (!active || Object.is(active.values[name], value)) return;
    fields({ ...active.values, [name]: value }, key);
  }
  function highlight(edit, key) {
    if (!active || pending) return;
    if (active.overlayId) { void save({ type: "highlight", basis: active.basis, edit }, "Edit Table highlight", key); return; }
    const values = structuredClone(active.values);
    if (edit.kind === "set_rows") values.highlightRows = edit.rows;
    else if (edit.kind === "clear_word") delete values.highlightWord;
    else {
      const row = model().activeDraft.blocks.find(row => row.id === active.rowId);
      const token = row.tokens.find(token => token.id === edit.tokenId);
      if (!token) return;
      values.highlightWord = { blockId: row.id, tokenId: token.id, quotedWord: token.value, affinity: "before", anchorVersion: row.version };
    }
    active.picking = false;
    fields(values, key);
  }
  function toggle(number, checked) {
    const rows = new Set(active.values.highlightRows);
    if (checked) rows.add(number); else rows.delete(number);
    highlight({ kind: "set_rows", rows: [...rows].sort((a, b) => a - b) }, "row-" + number);
  }
  function acceptPaste(text) {
    if (!active || pending) return;
    const result = pasteTable(text, active.values, schema);
    if (!result.ok) return issue(result.message);
    active.pasting = false;
    fields(result.values, "paste", "Replace Table data");
  }
  function pickWords(state) {
    const row = model().activeDraft.blocks.find(row => row.id === state.rowId);
    if (!row) return [];
    if (state.overlayId) return rangeTokens(row, state.basis.event.timing);
    const words = resolveSelection(model(), state.snapshot);
    return words ? row.tokens.filter(token => token.spoken !== false && token.startOffset >= words.startOffset && token.endOffset <= words.endOffset) : [];
  }
  function render(key) {
    if (!active || disposed || !shellReady) return;
    const state = active, values = state.values;
    const prevScroll = panel?.children[1]?.scrollTop ?? 0;
    panel?.remove();
    panel = createFloatingShell(document, ctx.viewport(), (state.overlayId ? "" : "New ") + "EV24 Table · fields");
    panel.dataset.z73Panel = "";
    panel.dataset.expanded = String(!!state.expanded);
    panel.dataset.picking = String(!!state.picking);
    panel.querySelector("#z70-floating-title").id = "z73-table-title";
    panel.setAttribute("aria-labelledby", "z73-table-title");
    const x = panel.querySelector("button");
    x.disabled = false; x.removeAttribute("aria-disabled"); x.removeAttribute("tabindex");
    x.addEventListener("click", () => close());
    const body = panel.children[1];
    body.classList.add("z73-body");
    const words = pickWords(state);
    const range = el(document, "div", "z73-range");
    range.append(el(document, "span", "", words.length ? "Over “" + words.map(word => word.value).join(" ") + "”" : "Table range unavailable"),
      el(document, "span", "z73-pin", "EV24 Table · revision 1 · pinned"));
    body.append(range);
    const title = input(document, "text", values.title, "title", v => setField("title", v, "title"));
    if (!state.overlayId) title.addEventListener("input", () => {
      state.values.title = title.value;
      const previewTitle = panel?.querySelector(".z73-preview-title");
      if (previewTitle) previewTitle.textContent = title.value;
    });
    body.append(field(document, "Title", title, "z73-title-field"));
    const line = el(document, "div", "z73-line");
    const rows = values.tableData.length - 1, columns = values.tableData[0]?.length ?? 0;
    line.append(el(document, "strong", "", "Table data"), el(document, "span", "z73-grow", rows > 0 ? rows + " rows × " + columns + " columns" : "Paste a table from a spreadsheet"),
      control(document, state.overlayId ? "Replace data" : rows > 0 ? "Paste again" : "Paste", () => {
        state.pasting = true; render("clipboard");
      }, "paste"),
      control(document, state.overlayId ? "Delete table" : "Clear", () => {
        if (state.overlayId) { state.confirmDelete = true; render("confirm-delete"); }
        else {
          state.values = { ...state.values, tableData: [], highlightRows: [] };
          delete state.values.highlightWord; delete state.values.columnWidths;
          state.message = ""; render("clipboard");
        }
      }, "clear", !state.overlayId && rows < 1));
    body.append(line);
    if (state.confirmDelete) {
      const confirm = el(document, "div", "z73-line");
      confirm.append(el(document, "span", "z73-grow", "Delete this Table?"),
        control(document, "Delete", () => void save({ type: "delete", basis: state.basis }, "Delete Table", "clear"), "confirm-delete"),
        control(document, "Cancel", () => { state.confirmDelete = false; render("clear"); }, "cancel-delete"));
      body.append(confirm);
    }
    if (state.pasting || rows < 1) {
      const clipboard = el(document, "textarea");
      clipboard.dataset.z73Key = "clipboard";
      clipboard.placeholder = "Paste spreadsheet cells here";
      clipboard.setAttribute("aria-label", "Paste spreadsheet cells");
      clipboard.addEventListener("paste", event => {
        if (!event.clipboardData) return;
        event.preventDefault();
        acceptPaste(event.clipboardData.getData("text/plain"));
      });
      body.append(clipboard, control(document, "Use pasted data", () => acceptPaste(clipboard.value), "use-paste"));
    }
    const check = tableCheck(values, schema);
    let view, fit;
    if (rows > 0 && check.ok) {
      view = renderTablePreview(document, values, check.layout, state.expanded, toggle, () => { state.expanded = !state.expanded; render("expand"); });
      body.append(view.wrap);
      const highlighted = values.highlightRows, word = values.highlightWord;
      const picking = el(document, "div", "z73-highlight");
      const actions = el(document, "div", "z73-line");
      actions.append(el(document, "strong", "z73-grow", highlighted.length ? "Highlighted: " + (highlighted.length === 1 ? "row " : "rows ") + highlighted.join(", ") : "No rows highlighted"));
      if (state.picking) {
        actions.append(control(document, "Picking a word…", () => {}, "pick", true),
          control(document, "Cancel", () => { state.picking = false; render("pick"); }, "cancel-pick"));
      } else {
        if (word) {
          const chip = el(document, "span", "z73-word", "◆ " + word.quotedWord);
          if (!highlighted.length) chip.dataset.dormant = "true";
          actions.append(chip);
        }
        actions.append(control(document, word ? "Change word" : "◆ Set highlight word", () => { state.picking = true; render("cancel-pick"); }, "pick", !highlighted.length || !words.length));
        if (word) {
          const clear = control(document, "✕", () => highlight({ kind: "clear_word" }, "pick"), "clear-word", !highlighted.length);
          clear.setAttribute("aria-label", "Clear highlight word");
          actions.append(clear);
        }
      }
      picking.append(actions, el(document, "span", "z73-note", state.picking ? "Click a word between the marks in the script, or choose a word below. Esc cancels."
        : word ? (highlighted.length ? "Rows light up at “" + word.quotedWord + "”." : "“" + word.quotedWord + "” is kept. Tick a row and it comes back.")
          : "No word set. Highlighted rows are visible throughout the Table."));
      if (state.picking) {
        const choices = el(document, "div", "z73-word-choices");
        for (const token of words) choices.append(control(document, token.value, () => highlight({ kind: "set_word", tokenId: token.id }, "pick"), "word-" + token.id));
        picking.append(choices);
      }
      body.append(picking);
      const options = el(document, "div", "z73-options");
      const layout = el(document, "div", "z73-line");
      const segments = el(document, "div", "z73-segments");
      for (const [id, label] of Object.entries(layoutNames)) {
        const possible = tableCheck({ ...values, layout: id }, schema);
        const button = control(document, label, () => setField("layout", id, "layout-" + id), "layout-" + id, !possible.ok);
        button.setAttribute("aria-pressed", String(values.layout === id));
        if (!possible.ok) button.title = possible.message;
        segments.append(button);
      }
      layout.append(segments, el(document, "span", "z73-note", layoutNames[check.layout] + (columns > schema.limits.twoGroups.maxColumns || columns < schema.limits.twoGroups.minColumns ? ". Two Groups needs 2 or 3 columns." : ".")));
      const size = input(document, "number", values.tableTextSize, "size", v => setField("tableTextSize", v, "size"));
      size.min = "1"; size.setAttribute("aria-label", "Table text size");
      const sizing = el(document, "div", "z73-line");
      fit = el(document, "span", "z73-fit");
      const shrink = input(document, "checkbox", values.shrinkToFit, "shrink", v => setField("shrinkToFit", v, "shrink"));
      sizing.append(size, field(document, "Shrink to fit", shrink, "z73-shrink"), fit);
      options.append(el(document, "strong", "", "Layout"), layout, el(document, "strong", "", "Text size"), sizing);
      body.append(options);
      const advanced = el(document, "details", "z73-advanced");
      advanced.open = !!state.advanced;
      advanced.addEventListener("toggle", () => { state.advanced = advanced.open; });
      advanced.append(el(document, "summary", "", "Advanced · column widths"));
      const widths = values.columnWidths ?? Array.from({ length: columns }, () => 1);
      const widthFields = el(document, "div", "z73-widths");
      widths.forEach((width, index) => {
        const node = input(document, "number", width, "width-" + index, value => {
          const next = [...widths]; next[index] = value; setField("columnWidths", next, "width-" + index);
        });
        node.min = "0.01"; node.step = "any";
        widthFields.append(field(document, "Column " + (index + 1), node));
      });
      advanced.append(widthFields, control(document, "Reset widths", () => {
        const next = { ...values }; delete next.columnWidths; fields(next, "reset-widths");
      }, "reset-widths", !values.columnWidths));
      body.append(advanced);
    }
    if (state.message) {
      const error = el(document, "div", "z73-refusal", state.message);
      error.setAttribute("role", "alert");
      body.append(error);
    }
    if (!state.overlayId) {
      const footer = el(document, "div", "z73-footer");
      footer.append(el(document, "span", "z73-grow", "Place the Table over the selected words."),
        control(document, "Cancel", () => close(), "cancel"),
        control(document, "Place table", () => void save({ type: "place", snapshot: state.snapshot, draftId: state.draftId, values: state.values }, "Place Table", "place"), "place", !check.ok));
      panel.append(footer);
    }
    frame.append(panel);
    if (state.overlayId) card(state.rowId, state.overlayId)?.setAttribute("data-z73-selected", "");
    paintMarks();
    if (state.picking && ctx.viewport() === "1024x768") {
      const prose = root.querySelector('[data-prose="' + CSS.escape(state.rowId) + '"]');
      if (prose) {
        const top = Math.max(76, Math.min(prose.getBoundingClientRect().bottom + 8, document.defaultView.innerHeight - panel.getBoundingClientRect().height - 12));
        panel.style.top = top + "px";
        panel.style.insetBlockStart = top + "px";
      }
    }
    body.scrollTop = prevScroll;
    if (view && fit) fitPreview(view, values, fit);
    if (key) panel.querySelector('[data-z73-key="' + CSS.escape(key) + '"]')?.focus({ preventScroll: true });
    state.focus = key;
  }
  function clicked(event) {
    const button = event.target.closest?.("[data-z73-edit]");
    if (!button || !edits?.writable) return;
    const row = button.closest("[data-z73-row]");
    if (row) edit(row.dataset.z73Row, button.dataset.z73Edit);
  }
  function keyboard(event) {
    if (!active || event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault(); event.stopPropagation();
    if (active.picking) { active.picking = false; render("pick"); }
    else if (active.expanded) { active.expanded = false; render("expand"); }
    else close();
  }
  // Clicking the original prose while picking resolves a real DOM caret offset,
  // not the text of a potentially repeated word. The keyboard buttons provide
  // the same exact-token action without changing the prose.
  function pickAt(event) {
    if (!active?.picking || pending) return;
    const prose = event.target.closest?.("[data-prose]");
    if (!prose) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.type !== "click" || prose.dataset.prose !== active.rowId) return;
    const rendered = event.target.closest?.("[data-w]")?.getAttribute("data-w");
    const current = pickWords(active);
    if (rendered && current.some(token => token.id === rendered)) {
      highlight({ kind: "set_word", tokenId: rendered }, "pick");
      return;
    }
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    const legacy = !caret && document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const node = caret?.offsetNode ?? legacy?.startContainer, offset = caret?.offset ?? legacy?.startOffset;
    if (!node || !prose.contains(node)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(prose); prefix.setEnd(node, offset);
    const fragment = prefix.cloneContents();
    fragment.querySelectorAll("[data-cap]").forEach(node => node.remove());
    const at = fragment.textContent.length;
    const token = current.find(token => token.startOffset <= at && at < token.endOffset);
    if (token) highlight({ kind: "set_word", tokenId: token.id }, "pick");
  }
  // Saved markers are also visible before an editor opens the panel. Read-only
  // script stages do not attach editing listeners to the surrounding page.
  paintMarks();
  document.addEventListener("click", clicked);
  document.addEventListener("keydown", keyboard, true);
  document.addEventListener("pointerdown", pickAt, true);
  document.addEventListener("click", pickAt, true);
  const carried = ctx.carry(() => active && structuredClone(active));
  if (carried && edits?.writable) {
    if (carried.overlayId) {
      const found = tableOccurrence(model(), carried.rowId, carried.overlayId);
      if (found) {
        carried.basis = tableBasis(model(), carried.rowId, carried.overlayId);
        carried.values = structuredClone(found.event.table.values);
        start(carried);
      }
    } else if (model().activeDraft.id === carried.draftId && resolveSelection(model(), carried.snapshot)) start(carried);
  }
  return { begin, get ready() { return ready; }, resize: () => { if (active) render(active.focus); }, dispose() {
    disposed = true;
    close(false);
    clearMarks();
    document.removeEventListener("click", clicked);
    document.removeEventListener("keydown", keyboard, true);
    document.removeEventListener("pointerdown", pickAt, true);
    document.removeEventListener("click", pickAt, true);
  } };
}
