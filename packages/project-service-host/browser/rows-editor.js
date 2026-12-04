import { retainedTransition } from "./transition-menu.js";

/*
 * Row authoring controls for the read-only renderer.
 *
 * This module owns DOM state only. Every document change is emitted through
 * `command`; the caller applies the pure contract command and rerenders.
 */

const ROW_TYPES = new Set(["narration", "direction", "note_draft", "visual_only"]);
const GENERATED = "[data-rows-editor-generated]";

function isRow(value) {
  return !!value && typeof value === "object" && ROW_TYPES.has(value.type) && typeof value.id === "string";
}

function blocksOf(scriptDocument) {
  const blocks = scriptDocument?.activeDraft?.blocks;
  return Array.isArray(blocks) ? blocks : [];
}

function shortText(value, fallback) {
  const text = typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  if (!text) return fallback;
  return text.length > 96 ? `${text.slice(0, 93)}…` : text;
}

/** Content-based labels are stable across insertion, movement and undo. */
export function rowLabel(block) {
  if (!isRow(block)) return "Empty row";
  if (block.type === "visual_only") return "Visual-only row";
  const fallback = block.type === "direction" ? "Empty direction" :
    block.type === "note_draft" ? "Empty draft note" : "Empty narration";
  return shortText(block.text, fallback);
}

/** Return the active rows grouped by the section heading immediately before them. */
export function rowSections(blocks) {
  const result = [];
  let sectionId = null;
  let rows = [];
  const push = () => {
    result.push({ sectionId, rows });
    rows = [];
  };

  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === "section") {
      push();
      sectionId = typeof block.id === "string" ? block.id : null;
    } else if (isRow(block)) {
      rows.push(block);
    }
  }
  push();
  return result;
}

function rowIndex(blocks) {
  const index = new Map();
  for (const section of rowSections(blocks)) {
    section.rows.forEach((row, position) => index.set(row.id, {
      row,
      rows: section.rows,
      sectionId: section.sectionId,
      position,
    }));
  }
  return index;
}

/** Select an inclusive contiguous range. Ranges cannot cross a section break. */
export function rowRange(blocks, anchorId, focusId) {
  const index = rowIndex(blocks);
  const anchor = index.get(anchorId);
  const focus = index.get(focusId);
  if (!anchor || !focus || anchor.sectionId !== focus.sectionId) return null;
  const from = Math.min(anchor.position, focus.position);
  const to = Math.max(anchor.position, focus.position);
  return anchor.rows.slice(from, to + 1).map((row) => row.id);
}

/** Every exact insertion gap, including before/after a section's rows. */
export function rowGaps(blocks) {
  return rowSections(blocks).flatMap(({ sectionId, rows }) => {
    const gaps = [];
    for (let position = 0; position <= rows.length; position += 1) {
      gaps.push({
        sectionId,
        afterRowId: rows[position - 1]?.id ?? null,
        beforeRowId: rows[position]?.id ?? null,
      });
    }
    return gaps;
  });
}

function gapKey(gap) {
  return [gap.sectionId ?? "", gap.afterRowId ?? "", gap.beforeRowId ?? ""].join("|");
}

// Mirrors the contract's structural row shape; verified source handles are
// decided only by the compiler, not by the browser.
function transitionClipRow(row) {
  const mutedClip = (payload) => payload?.kind === "visual" &&
    payload.pictureKind === "clip" && payload.audioPolicy === "mute";
  if (row.type === "visual_only") return !row.additionalVisuals?.length && mutedClip(row.payload);
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection === true ||
      row.overlayEvents?.length !== 0 || row.primaryVisualSequence?.slots.length !== 1) return false;
  const slot = row.primaryVisualSequence.slots[0];
  return slot.kind === "content" && slot.relation.kind === "base" &&
    slot.boundaryBefore.kind === "row_start" && slot.playoutPolicy === "match_structural_interval" &&
    mutedClip(slot.payload);
}

// Capture exact identities; resolve their versions only when the queued
// command runs, after preceding narration edits have been applied.
const transitionCommands = new WeakMap();

// Keep the insertion gaps section-local. Only the incoming row's gap owns
// the picture boundary, including across any number of empty headings.
function decorateTransition(state, divider, gap, blocks) {
  if (!gap.beforeRowId) return;
  const rows = blocks.filter(isRow);
  const index = rows.findIndex((row) => row.id === gap.beforeRowId);
  const to = rows[index];
  if (!to) return;
  const firstPicture = rows.find((row) => row.type === "visual_only" ||
    row.type === "narration" && row.state === "active");
  const opening = firstPicture?.id === to.id;
  const from = opening ? undefined : rows[index - 1];
  if (!opening && !from) return;
  const intents = state.scriptDocument.rowTransitions ?? [];
  const pair = (intent) => intent.fromRowId === from?.id && intent.toRowId === to.id;
  const saved = intents.find((intent) => pair(intent) && intent.state === "active");
  // Mirror rowTransitionConflictsV2: the opening and next dissolve may
  // coexist; their actual overlap is checked by the compiler.
  const occupied = intents.some((intent) => pair(intent) || from &&
    intent.fromRowId !== undefined && intent.state === "active" &&
    [intent.fromRowId, intent.toRowId].some((id) => id === from.id || id === to.id));
  if (!saved && (state.chooseTransition === null || occupied || !transitionClipRow(to) || from && !transitionClipRow(from))) return;
  divider.classList.add("row-divider--transition");
  if (!gap.afterRowId || !gap.beforeRowId) divider.classList.add("row-divider--transition-no-options");
  const context = opening ? `from black before “${rowLabel(to)}”` :
    `between “${rowLabel(from)}” and “${rowLabel(to)}”`;
  const control = button(state.root.ownerDocument, "row-divider__transition",
    saved ? `Remove transition ${context}` : `Add transition ${context}`,
    saved ? "Remove" : opening ? "Add transition · from black" : "Add transition");
  const qualification = opening
    ? "Opening fade requires a verified reused 24 fps clip with at least 24 frames of source handle and picture duration. Build refuses unsupported fades."
    : "Adding a dissolve requires current verified timing and source handles. Build still verifies the delivered media.";
  if (!saved || opening) control.title = qualification;
  control.dataset.rowTransition = saved ? "remove" : "add";
  transitionCommands.set(control, {
    kind: saved ? "remove_row_transition" : "add_row_transition",
    ...(saved ? { transitionId: saved.id } : {}),
    ...(from ? { fromRowId: from.id, expectedFromVersion: from.version } : {}),
    toRowId: to.id, expectedToVersion: to.version,
  });
  if (saved) {
    const chip = state.root.ownerDocument.createElement("span");
    chip.className = "row-divider__transition-chip";
    chip.dataset.rowTransitionId = saved.id;
    if (opening) chip.title = qualification;
    const caption = state.root.ownerDocument.createElement("span");
    caption.textContent = (opening ? saved.effect + " · from black" : saved.effect) +
      (retainedTransition(state.scriptDocument, saved.effect) ? " · retained (not in menu)" : "");
    caption.title = caption.textContent;
    chip.append(caption);
    if (state.editTransition && saved.effect === "Cross Dissolve") {
      const edit = button(state.root.ownerDocument, "row-divider__transition", "Edit transition " + context, "Edit");
      edit.dataset.rowTransitionEdit = saved.id;
      edit.addEventListener("click", () => state.editTransition(edit, { ...transitionCommands.get(control), kind: "edit_row_transition" }));
      chip.append(edit);
    }
    chip.append(control);
    divider.append(chip);
  } else {
    divider.append(control);
  }
}

function rowsInRoot(root) {
  return [...root.children].filter((child) => child.classList?.contains("script-row"));
}

function rowNode(root, rowId) {
  return rowsInRoot(root).find((row) => row.dataset.rowId === rowId) ?? null;
}

function button(ownerDocument, className, label, text = label) {
  const element = ownerDocument.createElement("button");
  element.type = "button";
  element.className = className;
  element.setAttribute("aria-label", label);
  element.textContent = text;
  return element;
}

function removeGenerated(root) {
  root.querySelectorAll(GENERATED).forEach((element) => element.remove());
}

function currentRangeIds(state) {
  if (!state.range) return [];
  return rowRange(blocksOf(state.scriptDocument), state.range.anchorId, state.range.focusId) ?? [];
}

function confirmDelete(state, rowIds) {
  if (typeof state.confirmDelete === "function") return state.confirmDelete(rowIds);
  if (typeof globalThis.confirm !== "function") return true;
  const subject = rowIds.length === 1 ? "this row" : `${rowIds.length} selected rows`;
  return globalThis.confirm(`Delete ${subject}?`);
}

function setFocusedRow(root, rowId) {
  for (const row of rowsInRoot(root)) row.tabIndex = row.dataset.rowId === rowId ? 0 : -1;
}

function focusRow(root, rowId) {
  const row = rowNode(root, rowId);
  if (!row) return;
  row.focus();
  row.scrollIntoView?.({ block: "nearest" });
}

function focusRowMenu(root, rowId) {
  rowNode(root, rowId)?.querySelector("[data-row-action-trigger]")?.focus();
}

function rangeSummary(state, ids) {
  const index = rowIndex(blocksOf(state.scriptDocument));
  const first = index.get(ids[0]);
  const last = index.get(ids.at(-1));
  if (!first || !last) return `${ids.length} ${ids.length === 1 ? "row" : "rows"} selected`;
  return `${ids.length} ${ids.length === 1 ? "row" : "rows"} selected, from “${rowLabel(first.row)}” to “${rowLabel(last.row)}”`;
}

function closeMenus(root) {
  root.querySelectorAll("[data-row-action-menu], [data-section-action-menu], [data-row-gap-menu]").forEach((menu) => { menu.hidden = true; });
  root.querySelectorAll("[data-row-action-trigger], [data-section-action-trigger], [data-row-add-options]").forEach((trigger) => {
    trigger.setAttribute("aria-expanded", "false");
  });
}

function sectionHeading(state, sectionId) {
  return [...state.root.querySelectorAll(".script-section-heading[data-section-id]")]
    .find((heading) => heading.dataset.sectionId === sectionId) ?? null;
}

function closeTitleForm(state) {
  state.root.querySelector("[data-section-title-form]")?.remove();
}

function openTitleForm(state, { sectionId, destination } = {}) {
  if (state.busy) return;
  closeTitleForm(state);
  closeMenus(state.root);
  const creating = !!destination;
  const heading = creating ? null : sectionHeading(state, sectionId);
  const section = blocksOf(state.scriptDocument).find((block) => block.type === "section" && block.id === sectionId);
  if (!creating && (!heading || !section)) return;
  const ownerDocument = state.root.ownerDocument;
  const form = ownerDocument.createElement("form");
  form.className = "section-title-form";
  form.dataset.rowsEditorGenerated = "true";
  form.dataset.sectionTitleForm = "true";
  const input = ownerDocument.createElement("input");
  input.type = "text";
  input.maxLength = 300;
  input.autocomplete = "off";
  input.setAttribute("aria-label", creating ? "New section title" : "Rename section title");
  input.value = creating ? "" : section.title;
  const save = button(ownerDocument, "section-title-form__save", creating ? "Add section" : "Save section title", "Save");
  save.type = "submit";
  const cancel = button(ownerDocument, "section-title-form__cancel", "Cancel section title", "Cancel");
  cancel.addEventListener("click", () => closeTitleForm(state));
  form.append(input, save, cancel);
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeTitleForm(state);
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title || !creating && title === section.title) {
      closeTitleForm(state);
      return;
    }
    const command = creating
      ? { kind: "create_section", sectionId: randomId(state), title, destination }
      : { kind: "rename_section", sectionId, title };
    input.disabled = true;
    save.disabled = true;
    const accepted = await emit(state, command, creating ? "Add section" : "Rename section");
    if (accepted) closeTitleForm(state);
    else if (form.isConnected) { input.disabled = false; save.disabled = false; input.focus(); }
  });
  if (creating) {
    const divider = [...state.root.querySelectorAll(".row-divider[data-row-gap]")]
      .find((candidate) => candidate.dataset.rowGap === gapKey(destination));
    if (!divider) return;
    divider.append(form);
  } else heading.append(form);
  input.focus();
  if (!creating) input.select();
}

function decorateSectionHeadings(state) {
  const blocks = blocksOf(state.scriptDocument);
  for (const [index, block] of blocks.entries()) {
    if (block.type !== "section") continue;
    const heading = sectionHeading(state, block.id);
    if (!heading) continue;
    const actions = state.root.ownerDocument.createElement("div");
    actions.className = "section-heading-actions";
    actions.dataset.rowsEditorGenerated = "true";
    const trigger = button(state.root.ownerDocument, "section-heading-actions__trigger", `Section actions for “${block.title}”`, "⋯");
    trigger.dataset.sectionActionTrigger = block.id;
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    const menu = state.root.ownerDocument.createElement("div");
    menu.className = "section-heading-actions__menu";
    menu.dataset.sectionActionMenu = block.id;
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    const rename = button(state.root.ownerDocument, "", "Rename section", "Rename");
    rename.dataset.sectionRename = block.id;
    rename.setAttribute("role", "menuitem");
    menu.append(rename);
    // A heading at the very start is the first section, not a removable break.
    if (index > 0) {
      const remove = button(state.root.ownerDocument, "", "Delete section break", "Delete break");
      remove.dataset.sectionDelete = block.id;
      remove.setAttribute("role", "menuitem");
      menu.append(remove);
    }
    actions.append(trigger, menu);
    heading.append(actions);
  }
}

function makeRowActions(state, rowElement) {
  const rowId = rowElement.dataset.rowId;
  const row = rowIndex(blocksOf(state.scriptDocument)).get(rowId)?.row;
  const label = rowLabel(row);
  const actions = state.root.ownerDocument.createElement("div");
  actions.className = "row-actions";
  actions.dataset.rowActions = "true";
  actions.dataset.rowsEditorGenerated = "true";

  const trigger = button(state.root.ownerDocument, "", "⋯");
  trigger.className = "row-actions__trigger";
  trigger.dataset.rowActionTrigger = "true";
  trigger.draggable = true;
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-label", `Row actions for “${label}”`);
  actions.append(trigger);

  const menu = state.root.ownerDocument.createElement("div");
  menu.className = "row-actions__menu";
  menu.dataset.rowActionMenu = "true";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  if (typeof state.stashRow === "function") {
    const stash = button(state.root.ownerDocument, "",
      row?.stashOrigin?.returnEligible ? "Return to stash" : "Stash row");
    stash.dataset.rowStash = rowId;
    stash.dataset.rowAction = "stash";
    stash.setAttribute("role", "menuitem");
    menu.append(stash);
  }
  if (state.allowMusic && (row?.type === "narration" || row?.type === "visual_only")) {
    const addMusic = button(state.root.ownerDocument, "", "Add audio bed starting in this row");
    addMusic.dataset.rowMusicPicker = rowId;
    addMusic.setAttribute("role", "menuitem");
    addMusic.setAttribute("aria-haspopup", "dialog");
    menu.append(addMusic);
  }
  const deleteButton = button(state.root.ownerDocument, "", "Delete row");
  deleteButton.dataset.rowDelete = rowId;
  deleteButton.dataset.rowAction = "delete";
  deleteButton.setAttribute("role", "menuitem");
  menu.append(deleteButton);

  const selectButton = button(state.root.ownerDocument, "", "Select range");
  selectButton.dataset.rowSelectRange = rowId;
  selectButton.dataset.rowAction = "select-range";
  selectButton.setAttribute("role", "menuitem");
  menu.append(selectButton);

  const index = rowIndex(blocksOf(state.scriptDocument));
  for (const intent of state.scriptDocument.rowTransitions ?? []) {
    if (intent.state !== "needs_review" || (intent.fromRowId !== rowId && intent.toRowId !== rowId)) continue;
    const from = index.get(intent.fromRowId)?.row;
    const to = index.get(intent.toRowId)?.row;
    if (!to || intent.fromRowId !== undefined && !from) continue;
    trigger.classList.add("row-actions__trigger--review");
    trigger.textContent = "Review ⋯";
    trigger.setAttribute("aria-label", `Row actions for “${label}” — transition needs review`);
    const counterpart = rowId === from?.id ? to : from;
    const actionLabel = from ? `Remove reviewed transition with “${rowLabel(counterpart)}”` : "Remove reviewed transition from black";
    const remove = button(state.root.ownerDocument, "", actionLabel);
    remove.dataset.rowTransition = "remove";
    remove.setAttribute("role", "menuitem");
    transitionCommands.set(remove, {
      kind: "remove_row_transition", transitionId: intent.id,
      ...(from ? { fromRowId: from.id, expectedFromVersion: from.version } : {}),
      toRowId: to.id, expectedToVersion: to.version,
    });
    menu.append(remove);
  }

  const groupDelete = button(state.root.ownerDocument, "", "Delete group");
  groupDelete.dataset.rowRangeAction = "delete-group";
  groupDelete.dataset.rowAction = "delete-group";
  groupDelete.setAttribute("role", "menuitem");
  menu.append(groupDelete);

  const newRange = button(state.root.ownerDocument, "", "Select new range");
  newRange.dataset.rowRangeAction = "new-range";
  newRange.dataset.rowSelectRange = rowId;
  newRange.dataset.rowAction = "new-range";
  newRange.setAttribute("role", "menuitem");
  menu.append(newRange);

  actions.append(menu);
  rowElement.append(actions);
  for (const cue of state.allowMusic ? state.scriptDocument.rowAudioSpans ?? [] : []) {
    if (cue.startRowId !== rowId || (cue.role ?? "music") !== "music") continue;
    const face = state.root.ownerDocument.createElement("div");
    face.className = "row-music-cue";
    face.dataset.rowsEditorGenerated = "true";
    face.dataset.musicCueId = cue.id;
    const label = state.root.ownerDocument.createElement("span");
    const name = cue.source.researchSelection?.title ?? "Saved music cue";
    label.textContent = cue.review?.alert ? `${name} · ${cue.review.alert}` : name;
    const edit = button(state.root.ownerDocument, "", "Edit music cue");
    edit.setAttribute("aria-expanded", String(state.musicCueId === cue.id));
    edit.addEventListener("click", () => {
      state.musicCueId = state.musicCueId === cue.id ? null : cue.id;
      for (const other of state.root.querySelectorAll("[data-music-settings-panel]")) other.remove();
      for (const other of state.root.querySelectorAll("[data-edit-music-cue]")) {
        other.setAttribute("aria-expanded", String(other === edit && state.musicCueId === cue.id));
      }
      if (state.musicCueId === cue.id) {
        state.musicSettingsCache = null;
        renderMusicSettings(state, face, cue);
      }
    });
    edit.dataset.editMusicCue = cue.id;
    const remove = button(state.root.ownerDocument, "", "Remove audio bed");
    remove.dataset.removeMusicCue = cue.id;
    face.append(label, edit, remove);
    if (state.musicCueId === cue.id) renderMusicSettings(state, face, cue);
    rowElement.append(face);
  }
}

function renderMusicSettings(state, face, cue) {
  const doc = face.ownerDocument;
  const panel = doc.createElement("div");
  panel.className = "row-music-settings";
  panel.dataset.musicSettingsPanel = cue.id;
  panel.setAttribute("role", "group");
  const ordinal = (state.scriptDocument.rowAudioSpans ?? []).filter((span) => (span.role ?? "music") === "music")
    .findIndex((span) => span.id === cue.id) + 1;
  panel.setAttribute("aria-label", `Music cue M${ordinal} settings`);
  const savedValues = doc.createElement("p");
  const trim = cue.timing ? cue.timing.sourceInFrame : 0;
  savedValues.textContent = `Saved source trim: ${trim === undefined ? "derived from pins" : `${trim} frames`}; fade out: ${cue.settings.fadeOutMs === undefined ? "default" : `${cue.settings.fadeOutMs} ms`}.`;
  const status = doc.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Checking verified music timing…";
  panel.append(savedValues, status);
  face.append(panel);
  const basis = state.scriptDocument;
  if (state.musicSettingsCache?.basis !== basis || state.musicSettingsCache?.cueId !== cue.id) {
    state.musicSettingsCache = { basis, cueId: cue.id, promise: Promise.resolve().then(() => {
      if (typeof state.musicSettings !== "function") throw new Error("Current verified music timing is unavailable.");
      return state.musicSettings(basis, cue.id);
    }) };
  }
  void state.musicSettingsCache.promise.then((settings) => {
    if (!panel.isConnected || state.musicCueId !== cue.id || state.scriptDocument !== basis) return;
    status.textContent = "";
    savedValues.remove();
    const controls = [];
    const setBusy = (busy) => {
      for (const { input, slider, disabled } of controls) input.disabled = slider.disabled = busy || disabled;
    };
    function field(name, unit, initial, max, kind, property, disabled = false, defaultText = "") {
      const wrapper = doc.createElement("div");
      wrapper.className = "row-music-setting";
      const label = doc.createElement("span");
      label.textContent = name;
      const slider = doc.createElement("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = String(Math.max(initial, max, 0));
      slider.step = "1";
      slider.value = String(initial);
      slider.setAttribute("aria-label", `${name} slider (${unit})`);
      const input = doc.createElement("input");
      input.type = "number";
      input.step = "1";
      input.value = String(initial);
      input.setAttribute("aria-label", `${name} (${unit})`);
      const units = doc.createElement("span");
      units.textContent = unit;
      const detail = doc.createElement("small");
      detail.textContent = disabled ? "Derived from the other three pins; change the pin selection first." : defaultText;
      wrapper.append(label, slider, input, units, detail);
      panel.insertBefore(wrapper, status);
      controls.push({ input, slider, disabled });
      input.disabled = slider.disabled = disabled;
      let keyboard = false;
      let cancelled = false;
      let submitting = false;
      const reset = () => {
        slider.value = input.value = String(initial);
        detail.textContent = disabled ? "Derived from the other three pins; change the pin selection first." : defaultText;
      };
      const commit = async (value, origin) => {
        if (cancelled || submitting || disabled || state.busy || !panel.isConnected) return;
        if (value === initial) { reset(); return; }
        if (!Number.isSafeInteger(value)) {
          status.textContent = `Enter a whole number of ${unit}.`;
          reset();
          return;
        }
        submitting = true;
        setBusy(true);
        const accepted = await emit(state, { kind, cueId: cue.id, expectedRevision: basis.rowEditRevision ?? 0,
          [property]: value }, `Change ${name === "Source trim" ? "source trim" : "fade"} of M${ordinal}`);
        submitting = false;
        if (panel.isConnected && !accepted) {
          setBusy(false);
          reset();
          status.textContent = "Adjustment not saved. See the save status for how to correct it.";
        }
        if (accepted && state.musicCueId === cue.id) {
          state.musicFocus = { cueId: cue.id, label: origin.getAttribute("aria-label") };
        }
      };
      const adjustmentKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
      slider.addEventListener("pointerdown", () => { cancelled = false; });
      slider.addEventListener("pointercancel", () => { cancelled = true; reset(); });
      slider.addEventListener("input", () => {
        if (!cancelled) { input.value = slider.value; detail.textContent = ""; }
      });
      slider.addEventListener("change", () => {
        if (cancelled) reset();
        else if (!keyboard) void commit(slider.valueAsNumber, slider);
      });
      slider.addEventListener("keydown", (event) => {
        if (event.key === "Escape") { event.stopPropagation(); cancelled = true; reset(); }
        else if (adjustmentKeys.has(event.key)) {
          if (!keyboard) cancelled = false;
          keyboard = true;
          if (cancelled) event.preventDefault();
        }
      });
      slider.addEventListener("keyup", (event) => {
        if (adjustmentKeys.has(event.key)) {
          keyboard = false;
          void commit(slider.valueAsNumber, slider);
        }
      });
      slider.addEventListener("blur", () => {
        if (keyboard) { keyboard = false; void commit(slider.valueAsNumber, slider); }
      });
      input.addEventListener("input", () => {
        if (!keyboard) cancelled = false;
        if (!cancelled) detail.textContent = "";
      });
      input.addEventListener("change", () => {
        if (cancelled) reset();
        else if (!keyboard) void commit(input.valueAsNumber, input);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") { event.stopPropagation(); cancelled = true; reset(); }
        else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          if (!keyboard) cancelled = false;
          keyboard = true;
          if (cancelled) event.preventDefault();
        } else if (event.key === "Enter") {
          event.preventDefault();
          void commit(input.valueAsNumber, input);
        }
      });
      input.addEventListener("keyup", (event) => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          keyboard = false;
          void commit(input.valueAsNumber, input);
        }
      });
      input.addEventListener("blur", () => {
        if (keyboard) { keyboard = false; void commit(input.valueAsNumber, input); }
      });
    }
    field("Source trim", "frames", settings.sourceInFrame, settings.sourceFrames - 1,
      "set_music_cue_source_trim", "sourceInFrame", settings.trimDerived);
    field("Fade out", "ms", settings.fadeOutMs ?? settings.defaultFadeMs, settings.sourceDurationMs,
      "set_music_cue_fade_out", "fadeOutMs", false,
      settings.fadeOutMs === null ? `Default fade (${settings.defaultFadeFrames} frames)` : "");
    if (state.musicFocus?.cueId === cue.id) {
      const focus = [...panel.querySelectorAll("input")].find((node) => node.getAttribute("aria-label") === state.musicFocus.label);
      state.musicFocus = null;
      focus?.focus();
    }
  }).catch((error) => {
    if (panel.isConnected) status.textContent = error.message || "Current verified music timing is unavailable.";
  });
}

function openMusicPicker(state, rowId) {
  const row = rowIndex(blocksOf(state.scriptDocument)).get(rowId)?.row;
  if (!row || !["narration", "visual_only"].includes(row.type) || state.busy) return;
  closeMenus(state.root);
  // Restore the actual opener rather than the now-hidden menu item when
  // the native modal closes.
  focusRowMenu(state.root, rowId);
  const doc = state.root.ownerDocument;
  const dialog = doc.createElement("dialog");
  dialog.className = "row-music-picker";
  dialog.dataset.rowsEditorGenerated = "true";
  dialog.setAttribute("aria-label", `Add audio bed at the start of “${rowLabel(row)}”`);
  const heading = doc.createElement("h2");
  heading.textContent = "Add audio bed";
  const location = doc.createElement("p");
  location.textContent = `Starting at the beginning of “${rowLabel(row)}”`;
  const choices = doc.createElement("div");
  const status = doc.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Loading Research Music…";
  const projectSelect = doc.createElement("select");
  projectSelect.setAttribute("aria-label", "Research project");
  projectSelect.hidden = true;
  let loadGeneration = 0;
  const current = () => dialog.isConnected && dialog.open;
  const closePicker = () => {
    dialog.close();
    dialog.remove();
    focusRowMenu(state.root, rowId);
  };
  const load = async (projectId) => {
    const generation = ++loadGeneration;
    choices.replaceChildren();
    status.textContent = "Loading Research Music…";
    try {
      let offset = 0;
      do {
        const result = await state.musicChoices(projectId, offset);
        if (!current() || generation !== loadGeneration) return;
        for (const entry of result.music) {
          const selection = entry.selection;
          const item = doc.createElement("div");
          const caption = `${selection.title} · ${selection.startMs / 1000}–${selection.endMs / 1000} s`;
          if (entry.status === "candidate") {
            const choose = button(doc, "", caption);
            choose.addEventListener("click", async () => {
              if (!current() || state.busy) return;
              const intent = { kind: "create_row_audio_span", cueId: randomId(state),
                rowId, expectedRowVersion: row.version, selection };
              closePicker();
              await emit(state, intent, "Add audio bed");
              focusRowMenu(state.root, rowId);
            });
            item.append(choose);
          } else {
            item.textContent = `${caption} · ${entry.status === "relink_required" ? "Relink original required" : "Unavailable"}`;
          }
          choices.append(item);
        }
        offset = result.nextOffset;
      } while (offset !== null);
      status.textContent = choices.childElementCount ? "Choose an existing Music selection." : "No Music sources in this Research project.";
    } catch {
      if (!current() || generation !== loadGeneration) return;
      choices.replaceChildren();
      status.textContent = "Music sources are unavailable in this project editor.";
    }
  };
  projectSelect.addEventListener("change", () => void load(projectSelect.value));
  const cancel = button(doc, "", "Cancel");
  cancel.addEventListener("click", closePicker);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePicker();
  });
  dialog.append(heading, location, projectSelect, status, choices, cancel);
  state.root.append(dialog);
  dialog.showModal();
  cancel.focus();
  void (async () => {
    try {
      const result = await state.musicProjects();
      if (!current()) return;
      for (const project of result.projects) {
        const option = doc.createElement("option");
        option.value = project.id;
        option.textContent = project.name;
        projectSelect.append(option);
      }
      projectSelect.hidden = !result.projects.length;
      if (result.projects.length) await load(projectSelect.value);
      else status.textContent = "Music sources are unavailable in this project editor.";
    } catch {
      if (current()) status.textContent = "Music sources are unavailable in this project editor.";
    }
  })();
}

function updateRowActions(state, selected) {
  const groupSelected = !!state.range?.confirmed && selected.size > 1;
  for (const row of rowsInRoot(state.root)) {
    const isSelected = selected.has(row.dataset.rowId);
    row.classList.toggle("script-row--selected", isSelected);
    row.dataset.rangeSelected = String(isSelected);
    row.querySelectorAll("[data-row-range-action]").forEach((action) => {
      action.hidden = !isSelected || !groupSelected;
    });
    row.querySelectorAll("[data-row-action='stash'], [data-row-action='delete'], [data-row-action='select-range']").forEach((action) => {
      action.hidden = isSelected && groupSelected;
    });
  }
}

function updateRangeState(state) {
  const ids = currentRangeIds(state);
  const selected = new Set(ids);
  updateRowActions(state, selected);
  state.root.querySelectorAll(GENERATED).forEach((element) => {
    if (element.classList.contains("row-range-toolbar")) element.remove();
  });
  if (!state.range) {
    delete state.root.dataset.rowRangeMode;
    setFocusedRow(state.root, "");
    return;
  }

  state.root.dataset.rowRangeMode = state.range.confirmed ? "confirmed" : "choosing";
  const toolbar = state.root.ownerDocument.createElement("div");
  toolbar.className = "row-range-toolbar";
  toolbar.dataset.rowsEditorGenerated = "true";
  toolbar.setAttribute("role", "status");
  toolbar.setAttribute("aria-live", "polite");

  const hint = state.root.ownerDocument.createElement("span");
  hint.className = "row-range-toolbar__hint";
  if (state.range.message) hint.classList.add("row-range-toolbar__hint--error");
  hint.textContent = state.range.confirmed ? rangeSummary(state, ids) :
    state.range.message || "Select the last row in the range. Escape cancels.";
  toolbar.append(hint);

  if (ids.length > 0 && state.range.confirmed) {
    const isGroup = ids.length > 1;
    const deleteButton = button(
      state.root.ownerDocument,
      "row-range-toolbar__delete",
      isGroup ? "Delete selected rows" : "Delete selected row",
      isGroup ? "Delete group" : "Delete row",
    );
    deleteButton.dataset.rowRangeDelete = "true";
    toolbar.append(deleteButton);
    if (isGroup && state.stashGroup) {
      const stash = button(state.root.ownerDocument, "", "Stash selected rows", "Stash group");
      stash.dataset.rowRangeStash = "true";
      toolbar.append(stash);
    }
  }
  const cancelButton = button(state.root.ownerDocument, "row-range-toolbar__cancel", "Cancel row range", "Cancel");
  cancelButton.dataset.rowRangeCancel = "true";
  toolbar.append(cancelButton);
  state.root.prepend(toolbar);
  setFocusedRow(state.root, state.range.focusId);
}

function decorateGaps(state) {
  state.root.querySelectorAll(".row-divider[data-rows-editor-generated]").forEach((element) => element.remove());
  const blocks = blocksOf(state.scriptDocument);
  const rows = new Map(rowsInRoot(state.root).map((row) => [row.dataset.rowId, row]));
  const headings = [...state.root.children].filter((child) => child.classList?.contains("script-section-heading"));
  const headingBySection = new Map();
  let headingIndex = 0;
  for (const section of rowSections(blocks)) {
    if (section.sectionId !== null) headingBySection.set(section.sectionId, headings[headingIndex++] ?? null);
  }

  for (const gap of rowGaps(blocks)) {
    const divider = state.root.ownerDocument.createElement("div");
    divider.className = "row-divider";
    divider.dataset.rowsEditorGenerated = "true";
    divider.dataset.rowGap = gapKey(gap);
    divider.dataset.sectionId = gap.sectionId ?? "";
    if (gap.afterRowId) divider.dataset.afterRowId = gap.afterRowId;
    if (gap.beforeRowId) divider.dataset.beforeRowId = gap.beforeRowId;
    const add = button(state.root.ownerDocument, "row-divider__add", "Add row", "+ Add row");
    add.dataset.rowAdd = "true";
    divider.append(add);
    if (gap.afterRowId !== null && gap.beforeRowId !== null) {
      const trigger = button(state.root.ownerDocument, "row-divider__section", "Add row options", "▾");
      trigger.dataset.rowAddOptions = "true";
      trigger.setAttribute("aria-haspopup", "menu");
      trigger.setAttribute("aria-expanded", "false");
      const menu = state.root.ownerDocument.createElement("div");
      menu.className = "row-divider__menu";
      menu.dataset.rowGapMenu = "true";
      menu.setAttribute("role", "menu");
      menu.hidden = true;
      const section = button(state.root.ownerDocument, "", "Add section");
      section.dataset.sectionAdd = "true";
      section.setAttribute("role", "menuitem");
      menu.append(section);
      divider.append(trigger, menu);
    }
    decorateTransition(state, divider, gap, blocks);

    const before = gap.beforeRowId ? rows.get(gap.beforeRowId) : null;
    const after = gap.afterRowId ? rows.get(gap.afterRowId) : null;
    if (before) before.before(divider);
    else if (after) after.after(divider);
    else if (gap.sectionId !== null && headingBySection.get(gap.sectionId)) headingBySection.get(gap.sectionId).after(divider);
    else {
      const firstHeading = headings[0];
      if (firstHeading) firstHeading.before(divider);
      else state.root.append(divider);
    }
  }
}

function decorate(state) {
  if (state.musicCueId && !(state.scriptDocument.rowAudioSpans ?? []).some((cue) => cue.id === state.musicCueId)) {
    state.musicCueId = null;
    state.musicSettingsCache = null;
    state.musicFocus = null;
  }
  removeGenerated(state.root);
  for (const row of rowsInRoot(state.root)) makeRowActions(state, row);
  decorateGaps(state);
  decorateSectionHeadings(state);
  if (state.range && !rowRange(blocksOf(state.scriptDocument), state.range.anchorId, state.range.focusId)) state.range = null;
  updateRangeState(state);
}

function eventElement(event) {
  const target = event.target;
  return target && typeof target.closest === "function" ? target : null;
}

function rowFromEvent(event) {
  return eventElement(event)?.closest(".script-row") ?? null;
}

function rowIdFromEvent(event) {
  return rowFromEvent(event)?.dataset.rowId ?? null;
}

function gapFromDivider(divider) {
  return {
    sectionId: divider.dataset.sectionId || null,
    afterRowId: divider.dataset.afterRowId ?? null,
    beforeRowId: divider.dataset.beforeRowId ?? null,
  };
}

function destinationForDrop(state, rowIds, targetId, placeBefore) {
  const blocks = blocksOf(state.scriptDocument);
  const target = rowIndex(blocks).get(targetId);
  if (!target || rowIds.some((id) => !rowIndex(blocks).has(id))) return null;
  const remaining = target.rows.filter((row) => !rowIds.includes(row.id));
  const targetPosition = remaining.findIndex((row) => row.id === targetId);
  if (targetPosition < 0) return null;
  const position = placeBefore ? targetPosition : targetPosition + 1;
  return {
    sectionId: target.sectionId,
    afterRowId: remaining[position - 1]?.id ?? null,
    beforeRowId: remaining[position]?.id ?? null,
  };
}

function destinationForGap(state, rowIds, gap) {
  const section = rowSections(blocksOf(state.scriptDocument)).find((part) => part.sectionId === gap.sectionId);
  if (!section || !section.rows.some((row) => row.id === gap.afterRowId) && gap.afterRowId !== null ||
      !section.rows.some((row) => row.id === gap.beforeRowId) && gap.beforeRowId !== null) return null;
  const remaining = section.rows.filter((row) => !rowIds.includes(row.id));
  const position = gap.beforeRowId === null
    ? remaining.length
    : remaining.findIndex((row) => row.id === gap.beforeRowId);
  if (position < 0) return null;
  return {
    sectionId: gap.sectionId,
    afterRowId: remaining[position - 1]?.id ?? null,
    beforeRowId: remaining[position]?.id ?? null,
  };
}

function clearRange(state) {
  state.range = null;
  closeMenus(state.root);
  updateRangeState(state);
}

async function emit(state, command, label) {
  if (state.busy || typeof state.command !== "function") return false;
  state.busy = true;
  closeMenus(state.root);
  try {
    const result = await state.command(command, label);
    const failed = result === false || result?.ok === false;
    if (!failed) {
      state.range = null;
      updateRangeState(state);
    }
    return !failed;
  } catch (error) {
    state.onCommandError?.(error, command, label);
    return false;
  } finally {
    state.busy = false;
  }
}

function randomId(state) {
  if (typeof state.idFactory === "function") return state.idFactory();
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  throw new Error("A UUID factory is required to add a row in this browser.");
}

function beginRange(state, rowId) {
  if (!rowIndex(blocksOf(state.scriptDocument)).has(rowId)) return;
  state.range = { anchorId: rowId, focusId: rowId, confirmed: false, message: "" };
  decorate(state);
  focusRow(state.root, rowId);
}

function finishPointerRange(state, rowId) {
  if (!state.range || !rowId) return;
  const ids = rowRange(blocksOf(state.scriptDocument), state.range.anchorId, rowId);
  if (!ids) {
    state.range.message = "A range stays within one section. Choose a row in the same section.";
    updateRangeState(state);
    return;
  }
  state.range.focusId = rowId;
  state.range.confirmed = true;
  state.range.message = "";
  updateRangeState(state);
}

function moveRangeFocus(state, direction) {
  if (!state.range) return;
  const info = rowIndex(blocksOf(state.scriptDocument)).get(state.range.focusId);
  const next = info?.rows[info.position + direction];
  if (!next) return;
  state.range.focusId = next.id;
  state.range.confirmed = false;
  state.range.message = "";
  updateRangeState(state);
  focusRow(state.root, next.id);
}

function handleClick(state, event) {
  const target = eventElement(event);
  if (!target) return;

  const musicPicker = target.closest("[data-row-music-picker]");
  if (musicPicker) {
    openMusicPicker(state, musicPicker.dataset.rowMusicPicker);
    return;
  }
  const removeMusic = target.closest("[data-remove-music-cue]");
  if (removeMusic) {
    const cueId = removeMusic.dataset.removeMusicCue;
    const rowId = rowIdFromEvent(event);
    if (!state.busy && cueId && rowId) {
      void emit(state, { kind: "delete_row_audio_span", cueId }, "Remove audio bed")
        .then(() => focusRowMenu(state.root, rowId));
    }
    return;
  }

  const transition = target.closest("[data-row-transition]");
  if (transition) {
    const intent = transitionCommands.get(transition);
    if (!intent || state.busy) return;
    const adding = intent.kind === "add_row_transition";
    const captured = adding ? { ...intent, transitionId: randomId(state) } : intent;
    if (adding && state.chooseTransition) {
      void state.chooseTransition(transition, captured);
      return;
    }
    void emit(state, (latest) => {
      const rows = rowIndex(blocksOf(latest));
      const from = rows.get(captured.fromRowId)?.row;
      const to = rows.get(captured.toRowId)?.row;
      // The model still checks the exact pair, eligibility, and named intent.
      // Missing rows are refused rather than retargeted to new neighbors.
      return { ...captured,
        ...(captured.fromRowId === undefined ? {} : { expectedFromVersion: from?.version ?? captured.expectedFromVersion }),
        expectedToVersion: to?.version ?? captured.expectedToVersion };
    }, adding ? "Add transition" : "Remove transition");
    return;
  }

  const gapTrigger = target.closest("[data-row-add-options]");
  if (gapTrigger) {
    const menu = gapTrigger.parentElement?.querySelector("[data-row-gap-menu]");
    const open = !!menu && menu.hidden;
    closeMenus(state.root);
    if (menu) {
      menu.hidden = !open;
      gapTrigger.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button")?.focus();
    }
    return;
  }

  const sectionTrigger = target.closest("[data-section-action-trigger]");
  if (sectionTrigger) {
    const menu = sectionHeading(state, sectionTrigger.dataset.sectionActionTrigger)?.querySelector("[data-section-action-menu]");
    const open = !!menu && menu.hidden;
    closeMenus(state.root);
    if (menu) {
      menu.hidden = !open;
      sectionTrigger.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button")?.focus();
    }
    return;
  }
  const addSection = target.closest("[data-section-add]");
  if (addSection) {
    const divider = addSection.closest("[data-row-gap]");
    if (divider) openTitleForm(state, { destination: gapFromDivider(divider) });
    return;
  }
  const renameSection = target.closest("[data-section-rename]");
  if (renameSection) { openTitleForm(state, { sectionId: renameSection.dataset.sectionRename }); return; }
  const deleteSection = target.closest("[data-section-delete]");
  if (deleteSection) {
    closeTitleForm(state);
    void emit(state, { kind: "delete_section_break", sectionId: deleteSection.dataset.sectionDelete }, "Delete section break");
    return;
  }

  const trigger = target.closest("[data-row-action-trigger]");
  if (trigger) {
    const menu = trigger.parentElement?.querySelector("[data-row-action-menu]");
    const open = !!menu && menu.hidden;
    closeMenus(state.root);
    if (menu) {
      menu.hidden = !open;
      trigger.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button:not([hidden])")?.focus();
    }
    event.stopPropagation();
    return;
  }

  const add = target.closest("[data-row-add]");
  if (add) {
    const divider = add.closest("[data-row-gap]");
    const destination = divider ? gapFromDivider(divider) : null;
    if (!destination || typeof state.createBlankRow !== "function") return;
    const row = state.createBlankRow({ id: randomId(state), destination, scriptDocument: state.scriptDocument });
    if (row) void emit(state, { kind: "create_row", row, destination }, "Add row");
    return;
  }

  const stash = target.closest("[data-row-stash]");
  if (stash) {
    const rowId = stash.dataset.rowStash;
    if (!state.busy && rowId && typeof state.stashRow === "function") {
      closeMenus(state.root);
      void state.stashRow(rowId);
    }
    return;
  }

  const deleteButton = target.closest("[data-row-delete]");
  if (deleteButton) {
    const rowId = deleteButton.dataset.rowDelete;
    if (rowId && confirmDelete(state, [rowId])) void emit(state, { kind: "delete_rows", rowIds: [rowId] }, "Delete row");
    return;
  }

  const select = target.closest("[data-row-select-range]");
  if (select) {
    const rowId = select.dataset.rowSelectRange;
    if (!rowId) return;
    if (select.dataset.rowAction === "new-range") clearRange(state);
    beginRange(state, rowId);
    return;
  }

  if (target.closest("[data-row-range-stash]")) {
    const ids = currentRangeIds(state);
    if (ids.length > 1 && !state.busy) {
      state.busy = true;
      void Promise.resolve(state.stashGroup(ids)).then((ok) => {
        if (ok) clearRange(state);
      }).finally(() => { state.busy = false; });
    }
    return;
  }

  const groupDelete = target.closest("[data-row-range-delete], [data-row-range-action='delete-group']");
  if (groupDelete) {
    const ids = currentRangeIds(state);
    const label = ids.length > 1 ? "Delete group" : "Delete row";
    if (ids.length && confirmDelete(state, ids)) void emit(state, { kind: "delete_rows", rowIds: ids }, label);
    return;
  }

  if (target.closest("[data-row-range-cancel]")) {
    clearRange(state);
    return;
  }

  if (state.range && target.closest(".script-row") && !target.closest("[data-row-actions]")) {
    finishPointerRange(state, rowIdFromEvent(event));
    return;
  }
  if (!target.closest("[data-row-actions], [data-section-action-menu], .section-heading-actions, .row-divider")) closeMenus(state.root);
}

function handleKeydown(state, event) {
  if (event.key === "Escape") {
    if (state.range) {
      event.preventDefault();
      clearDrag(state);
      clearRange(state);
    } else if (eventElement(event)?.closest("[data-row-action-menu], [data-section-action-menu], [data-row-gap-menu]")) {
      event.preventDefault();
      const menu = eventElement(event)?.closest("[data-section-action-menu]");
      const gapMenu = eventElement(event)?.closest("[data-row-gap-menu]");
      closeMenus(state.root);
      if (menu) sectionHeading(state, menu.dataset.sectionActionMenu)?.querySelector("[data-section-action-trigger]")?.focus();
      else if (gapMenu) gapMenu.parentElement?.querySelector("[data-row-add-options]")?.focus();
    }
    return;
  }
  if (!state.range || eventElement(event)?.closest("[contenteditable], textarea, input, select, [data-row-action-menu], [data-row-action-trigger], .row-range-toolbar, .row-divider button")) return;
  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveRangeFocus(state, -1);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    moveRangeFocus(state, 1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    state.range.confirmed = true;
    state.range.message = "";
    updateRangeState(state);
    const ids = currentRangeIds(state);
    if (ids[0]) focusRowMenu(state.root, ids[0]);
  }
}

function handleDocumentPointerdown(state, event) {
  if (state.root.querySelector("[data-section-title-form]") &&
    !eventElement(event)?.closest("[data-section-title-form], [data-section-add], [data-section-rename]")) closeTitleForm(state);
  if (!state.range?.confirmed) return;
  const target = eventElement(event);
  if (!target) return;
  if (target.closest(".row-range-toolbar, .row-actions, [data-row-action-menu], [data-row-action-trigger], .section-heading-actions")) return;
  const row = target.closest(".script-row");
  if (row && currentRangeIds(state).includes(row.dataset.rowId)) return;
  clearRange(state);
}

function handleDragstart(state, event) {
  const trigger = eventElement(event)?.closest("[data-row-action-trigger]");
  if (!trigger || !event.dataTransfer) return;
  const sourceId = rowIdFromEvent(event);
  if (!sourceId) return;
  const selected = currentRangeIds(state);
  const rowIds = state.range && selected.includes(sourceId) ? selected : [sourceId];
  state.drag = { rowIds };
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", JSON.stringify({ rowIds }));
  if (state.onRowDrag) {
    state.onRowDrag(rowIds);
    event.dataTransfer.setData("application/x-vera-script-rows", "rows");
    event.dataTransfer.setDragImage(trigger, -12, -12);
  }
  rowIds.forEach((id) => rowNode(state.root, id)?.classList.add("script-row--dragging"));
}

function clearDrag(state) {
  rowsInRoot(state.root).forEach((row) => row.classList.remove("script-row--dragging", "script-row--drop-target"));
  state.root.querySelectorAll(".row-divider--drop-target").forEach((divider) => divider.classList.remove("row-divider--drop-target"));
  if (state.drag) state.onRowDrag?.(null);
  state.drag = null;
  state.dropDestination = null;
}

function handleDragover(state, event) {
  if (!state.drag) return;
  const target = eventElement(event);
  const targetRow = target?.closest(".script-row");
  const divider = target?.closest("[data-row-gap]");
  const rowIds = state.drag.rowIds;
  let destination = divider ? destinationForGap(state, rowIds, gapFromDivider(divider)) : null;
  if (targetRow && !divider) {
    const rect = targetRow.getBoundingClientRect();
    destination = destinationForDrop(state, rowIds, targetRow.dataset.rowId, event.clientY < rect.top + rect.height / 2);
  }
  if (!destination || rowIds.some((id) => destination.afterRowId === id || destination.beforeRowId === id)) {
    clearDragTargets(state);
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  clearDragTargets(state);
  targetRow?.classList.add("script-row--drop-target");
  divider?.classList.add("row-divider--drop-target");
  state.dropDestination = destination;
}

function clearDragTargets(state) {
  rowsInRoot(state.root).forEach((row) => row.classList.remove("script-row--drop-target"));
  state.root.querySelectorAll(".row-divider--drop-target").forEach((divider) => divider.classList.remove("row-divider--drop-target"));
  state.dropDestination = null;
}

function handleDrop(state, event) {
  if (!state.drag || !state.dropDestination) return;
  event.preventDefault();
  const rowIds = [...state.drag.rowIds];
  const destination = { ...state.dropDestination };
  clearDrag(state);
  void emit(state, { kind: "move_rows", rowIds, destination }, rowIds.length > 1 ? "Move rows" : "Move row");
}

function install(state) {
  state.root.addEventListener("click", state.onClick);
  state.root.ownerDocument.addEventListener("pointerdown", state.onDocumentPointerdown, true);
  state.root.addEventListener("keydown", state.onKeydown);
  state.root.addEventListener("dragstart", state.onDragstart);
  state.root.addEventListener("dragover", state.onDragover);
  state.root.addEventListener("drop", state.onDrop);
  state.root.addEventListener("dragend", state.onDragend);
}

function uninstall(state) {
  state.root.removeEventListener("click", state.onClick);
  state.root.ownerDocument.removeEventListener("pointerdown", state.onDocumentPointerdown, true);
  state.root.removeEventListener("keydown", state.onKeydown);
  state.root.removeEventListener("dragstart", state.onDragstart);
  state.root.removeEventListener("dragover", state.onDragover);
  state.root.removeEventListener("drop", state.onDrop);
  state.root.removeEventListener("dragend", state.onDragend);
}

const instances = new WeakMap();

/**
 * Decorate current `.script-row` elements and their dividers with authoring
 * controls. The callback may return a Promise; false or `{ ok: false }` keeps
 * range state in place. A successful callback should apply the contract
 * command and rerender before resolving.
 */
export function mountRowsEditor(root, scriptDocument, options = {}) {
  if (!root || !root.ownerDocument) return () => {};
  let state = instances.get(root);
  if (!state) {
    state = {
      root,
      scriptDocument,
      command: options.command,
      stashRow: options.stashRow,
      allowMusic: options.allowMusic,
      chooseTransition: options.chooseTransition,
      editTransition: options.editTransition,
      musicProjects: options.musicProjects,
      musicChoices: options.musicChoices,
      musicSettings: options.musicSettings,
      stashGroup: options.stashGroup,
      onRowDrag: options.onRowDrag,
      createBlankRow: options.createBlankRow,
      confirmDelete: options.confirmDelete,
      idFactory: options.idFactory,
      onCommandError: options.onCommandError,
      range: null,
      drag: null,
      dropDestination: null,
      busy: false,
    };
    state.onClick = (event) => handleClick(state, event);
    state.onDocumentPointerdown = (event) => handleDocumentPointerdown(state, event);
    state.onKeydown = (event) => handleKeydown(state, event);
    state.onDragstart = (event) => handleDragstart(state, event);
    state.onDragover = (event) => handleDragover(state, event);
    state.onDrop = (event) => handleDrop(state, event);
    state.onDragend = () => clearDrag(state);
    install(state);
    state.destroy = () => {
      clearDrag(state);
      uninstall(state);
      instances.delete(root);
    };
    instances.set(root, state);
  } else {
    state.scriptDocument = scriptDocument;
    Object.assign(state, options);
  }
  decorate(state);
  return state.destroy;
}

export function deleteRowsCommand(rowIds) {
  return { kind: "delete_rows", rowIds: [...rowIds] };
}

export function moveRowsCommand(rowIds, destination) {
  return { kind: "move_rows", rowIds: [...rowIds], destination: { ...destination } };
}

export function createRowCommand(row, destination) {
  return { kind: "create_row", row, destination: { ...destination } };
}

/**
 * Make the smallest valid authored blank row for the Add row control. The
 * contract keeps an empty narration row's single base picture, so new rows
 * start on the default On Camera passage until words are entered.
 */
export function createBlankNarrationRow({ id, idFactory } = {}) {
  const makeId = typeof idFactory === "function" ? idFactory : () => {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
    throw new Error("A UUID factory is required to create a blank row in this browser.");
  };
  const rowId = id ?? makeId();
  return {
    type: "narration",
    id: rowId,
    orderKey: `row-${rowId}`,
    text: "",
    tokens: [],
    primaryVisualSequence: {
      id: makeId(),
      slots: [{
        id: makeId(),
        kind: "content",
        relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" },
        payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval",
        version: 1,
      }],
      version: 1,
    },
    overlayEvents: [],
    timingPolicy: "narration_spine",
    state: "active",
    notes: [],
    version: 1,
  };
}
