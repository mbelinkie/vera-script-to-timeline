import { captureStashNoteDrop, captureSavedPlacement, draftGapChoices, savedPlacementCommand, stashOutlineMoveCommand } from "./stash-actions.js";
import { mountStashRowEditor } from "./stash-row-editor.js";
import { mountFootagePlayer } from "./footage-player.js";

const dragType = "application/x-vera-stash-note";
const itemDragType = "application/x-vera-stash-item";
const scriptRowsDragType = "application/x-vera-script-rows";
const scriptVisualDragType = "application/x-vera-visual";
const make = (doc, tag, text) => {
  const node = doc.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

function interiorTokens(row) {
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection) return [];
  return row.tokens.filter((token, index) => index > 0 &&
    token.spoken !== false && row.tokens[index - 1]?.spoken !== false);
}

function noteGaps(model, noteId) {
  return (model?.activeDraft?.blocks ?? []).flatMap((row, index) => {
    const tokens = interiorTokens(row);
    const first = tokens.length && captureStashNoteDrop(model, noteId, row.id, tokens[0].id);
    return !first ? [] : tokens.map((token) => ({
      intent: { ...first, beforeTokenId: token.id },
      label: `Row ${index + 1}: before “${token.value}” (character ${token.startOffset + 1}) in ${row.text.slice(0, 45)}`,
    }));
  });
}

function hiddenStashRows(model, hide) {
  if (!hide) return new Set();
  const rows = new Map((model?.stash ?? []).flatMap((bundle) => bundle.rows.map((row) => [row.id, row])));
  const outline = model?.stashOutline ?? [...rows.keys()].map((rowId) => ({ rowId, parentRowId: null }));
  const children = new Map();
  for (const entry of outline) if (entry.parentRowId !== null) {
    const list = children.get(entry.parentRowId) ?? [];
    list.push(entry.rowId);
    children.set(entry.parentRowId, list);
  }
  const visible = new Set();
  const needed = (rowId) => {
    const row = rows.get(rowId);
    if (!row) return false;
    const unfinished = row.stashChecklist?.completed !== true;
    const childNeeded = (children.get(rowId) ?? []).map(needed).some(Boolean);
    if (unfinished || childNeeded) visible.add(rowId);
    return unfinished || childNeeded;
  };
  for (const entry of outline) if (entry.parentRowId === null) needed(entry.rowId);
  return new Set(outline.filter((entry) => !visible.has(entry.rowId)).map((entry) => entry.rowId));
}

function caretRect(editor, offset) {
  const doc = editor.ownerDocument;
  const walker = doc.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (offset < node.length) {
      const range = doc.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      return range.getBoundingClientRect();
    }
    offset -= node.length;
  }
  return null;
}

/** The panel only projects saved state; all writes go through the ordinary editor queue. */
export function mountStashPanel({ root, script, actions, getDocument, onOpen, readOnly = () => false,
  selectedDropTarget = () => null, getScriptDrag = () => null, clearScriptDrag = () => {}, applyCommand, fetchProjection, getProjectVisualHoldMs, loadClip, pickClip = () => {}, sorting = () => false,
  pickResearch, startResearchDrag, getResearchDrag, captureResearch, placeResearch }) {
  const doc = root.ownerDocument;
  const toggle = doc.getElementById("open-stash");
  const form = root.querySelector("[data-stash-form]");
  const input = root.querySelector("#stash-note");
  const section = root.querySelector("#stash-section");
  const entries = root.querySelector("[data-stash-entries]");
  const status = root.querySelector("[data-stash-status]");
  const place = root.querySelector("[data-stash-place]");
  const destinations = root.querySelector("#stash-destination");
  const savedPlace = root.querySelector("[data-stash-saved-place]");
  const savedDestinations = root.querySelector("#stash-saved-destination");
  const savedConfirm = root.querySelector("[data-stash-saved-confirm]");
  const includeDescendants = root.querySelector("[data-stash-include-descendants]");
  const includeLabel = root.querySelector("[data-stash-include-label]");
  const hideCompleted = root.querySelector("[data-stash-hide-completed]");
  const textSize = root.querySelector("[data-stash-text-size]");
  const addSection = root.querySelector("[data-stash-add-section]");
  const addClip = root.querySelector("[data-stash-add-clip]");
  const editorHost = root.querySelector("[data-stash-editor-host]");
  const marker = make(doc, "span");
  marker.className = "stash-drop-cursor";
  marker.hidden = true;
  marker.setAttribute("aria-hidden", "true");
  doc.body.append(marker);
  const playerRoot = make(doc, "section");
  playerRoot.className = "footage-panel__preview stash-panel__preview";
  playerRoot.setAttribute("aria-label", "Stash saved footage preview");
  playerRoot.hidden = true;
  const playerHeading = make(doc, "div");
  playerHeading.className = "footage-panel__preview-heading";
  playerHeading.append(make(doc, "h3"), make(doc, "button", "Close preview"));
  playerHeading.lastChild.type = "button";
  playerHeading.lastChild.setAttribute("data-footage-preview-close", "");
  playerHeading.lastChild.addEventListener("click", () => stashPlayer.hide());
  playerRoot.append(playerHeading, make(doc, "p"), make(doc, "div"), make(doc, "p"), make(doc, "div"));
  playerHeading.firstChild.dataset.footagePreviewTitle = "";
  playerRoot.children[1].dataset.footagePreviewRange = "";
  playerRoot.children[1].className = "footage-panel__hint";
  playerRoot.children[2].dataset.footagePlayerMount = "";
  playerRoot.children[2].className = "footage-panel__player-mount";
  playerRoot.children[3].dataset.footagePlayerStatus = "";
  playerRoot.children[3].className = "footage-panel__hint";
  playerRoot.children[3].setAttribute("role", "status");
  playerRoot.children[3].setAttribute("aria-live", "polite");
  const playerControls = make(doc, "div");
  playerControls.className = "footage-panel__player-controls";
  playerControls.append(make(doc, "button", "Play saved range"), make(doc, "button", "Replay from start"));
  playerControls.firstChild.type = playerControls.lastChild.type = "button";
  playerControls.firstChild.dataset.footagePlay = "";
  playerControls.lastChild.dataset.footageReplay = "";
  playerRoot.append(playerControls);
  root.append(playerRoot);
  const stashPlayer = mountFootagePlayer(playerRoot);
  let rendered = "";
  let drag = null;
  let preview = null;
  let stashTarget = null;
  let researchPreview = null;
  let choices = [];
  let chosen = null;
  let savedChoice = null;
  let pending = false;
  // Audio placement prepares for a long time: track it per item and leave the shared
  // mutation guard free, so unrelated Stash edits are not refused meanwhile.
  const placingAudio = new Set();
  let generation = 0;
  let draftResetGeneration = 0;
  let editNoteRow = null;
  let editNoteText = null; // Unsaved edit buffer; survives closing and reopening Stash.
  let noteLocation = null;
  let rowEditor = null;
  try { hideCompleted.checked = localStorage.getItem("vera.authoring.stash-hide-completed") === "true"; } catch { /* Current tab preference still works. */ }
  try { textSize.value = localStorage.getItem("vera.authoring.stash-size") ?? "100"; } catch { textSize.value = "100"; }
  const setTextSize = () => {
    const percent = Math.max(80, Math.min(200, Number(textSize?.value) || 100));
    root.style.setProperty("--stash-text-scale", String(percent / 100));
    textSize?.setAttribute("aria-valuetext", `${percent}%`);
    try { localStorage.setItem("vera.authoring.stash-size", String(percent)); } catch { /* Current tab still scales. */ }
  };
  setTextSize();
  if (applyCommand && editorHost) rowEditor = mountStashRowEditor({ host: editorHost, getDocument,
    applyCommand, fetchProjection, getProjectVisualHoldMs, onSave: actions.saveMembers });
  const clearDrag = () => {
    entries.querySelector(".stash-entry--dragging")?.classList.remove("stash-entry--dragging");
    drag = null;
    preview = null;
    stashTarget = null;
    researchPreview = null;
    marker.hidden = true;
    marker.style.width = "3px";
    marker.style.height = "";
  };
  const cancelPlace = () => { chosen = null; choices = []; place.hidden = true; };

  const cancelSaved = () => { savedChoice = null; savedPlace.hidden = true; };
  function focusOpener(opener, rowId, action) {
    if (opener?.isConnected) { opener.focus(); return; }
    const entry = [...entries.querySelectorAll("[data-stash-row-id]")]
      .find((item) => item.dataset.stashRowId === rowId);
    (entry?.querySelector(`[data-saved-action="${action}"]`) ?? toggle).focus();
  }

  function close(focus = true, reset = false) {
    generation += 1;
    root.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    clearDrag();
    stashPlayer.hide();
    clearScriptDrag();
    cancelPlace();
    cancelSaved();
    if (reset) {
      draftResetGeneration += 1;
      input.value = ""; section.value = ""; noteLocation = null; editNoteRow = null; editNoteText = null;
    }
    status.textContent = "";
    if (focus) toggle.focus();
  }

  function open() {
    if (!root.hidden) { update(); return; }
    onOpen();
    root.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    rendered = "";
    update();
    toggle.focus();
  }

  function choose(noteId, opener) {
    cancelSaved();
    chosen = { noteId, opener };
    choices = noteGaps(getDocument(), noteId);
    destinations.replaceChildren(...choices.map(({ label }, index) => {
      const option = make(doc, "option", label);
      option.value = String(index);
      return option;
    }));
    place.hidden = !choices.length;
    if (!choices.length) {
      status.textContent = "No interior spoken-word insertion point is available.";
      cancelPlace();
      return;
    }
    destinations.focus();
  }

  function describeSavedPlacement() {
    if (savedChoice?.kind !== "place_stash_rows") return;
    const selected = new Set(savedChoice.rowIds);
    const branch = new Set(selected);
    let copied = 0;
    let moved = 0;
    let attached = 0;
    for (const entry of actions.view().flatMap((item) => item.entries)) {
      if (includeDescendants?.checked && branch.has(entry.parentRowId)) branch.add(entry.rowId);
      if (!branch.has(entry.rowId) || entry.row.stashChecklist?.completed &&
          !(entry.kind === "note" && selected.has(entry.rowId))) continue;
      if (entry.kind === "note") {
        copied++;
        if (entry.row.attachedFootage) attached++;
      } else moved++;
    }
    const changes = [];
    if (copied) changes.push(`copy ${copied} as spoken text${attached ? " with attached footage" : ""}`);
    if (moved) changes.push(`move ${moved} from Stash`);
    const count = copied + moved;
    root.querySelector("[data-stash-saved-description]").textContent = count
      ? `Places ${count} ${count === 1 ? "row" : "rows"} · ${changes.join(", ")}.`
      : "There is no unfinished material to place.";
    savedConfirm.disabled = count === 0;
  }

  function chooseSaved(entry, kind, opener, rowIds = entry.group ?
    getDocument()?.stashGroups?.find((group) => group.id === entry.group.id)?.rowIds ?? [entry.rowId] : [entry.rowId]) {
    if (readOnly() || pending) return;
    cancelPlace();
    cancelSaved();
    const model = getDocument();
    const gaps = draftGapChoices(model);
    if (includeDescendants) includeDescendants.checked = true;
    const include = kind === "place_stash_rows" ? true : undefined;
    const first = gaps.length && captureSavedPlacement(model, kind, rowIds, gaps[0].gap, include);
    if (!first) {
      status.textContent = "No exact Draft destination is available.";
      return;
    }
    // Every option shares the source and Draft snapshots captured at opening,
    // rather than recomputing an intent against a possibly changed head.
    const options = gaps.map(({ gap, label }) => ({
      label, intent: Object.freeze({ ...first, destination: gap }),
    }));
    const original = entry.originalDraft;
    const originalIndex = original.available ? options.findIndex(({ intent }) =>
      JSON.stringify(intent.destination) === JSON.stringify(original.gap)) : -1;
    savedChoice = { rowId: entry.rowId, rowIds: [...rowIds], opener, kind, options,
      includeEnabled: kind === "place_stash_rows", branch: entry.kind === "note" };
    const action = kind === "duplicate_stash_rows" ? "Duplicate as new" :
      kind === "place_stash_rows" ? "Place in script" : "Restore";
    root.querySelector("[data-stash-saved-description]").textContent =
      kind === "duplicate_stash_rows" ? "Create new authored identities; keep the saved original." :
        kind === "place_stash_rows" ? "Place this branch: notes are copied and checked; unfinished rows and clips move." :
          "Move the saved row back into Draft with its original identity.";
    if (includeLabel) includeLabel.hidden = !savedChoice.includeEnabled || !savedChoice.branch || !entry.hasDescendants;
    savedConfirm.textContent = action;
    savedConfirm.disabled = false;
    describeSavedPlacement();
    const placeholder = make(doc, "option", "Choose an exact Draft gap…");
    placeholder.value = "";
    savedDestinations.replaceChildren(placeholder, ...options.map(({ label }, index) => {
      const option = make(doc, "option", label);
      option.value = String(index);
      return option;
    }));
    savedDestinations.value = originalIndex < 0 ? "" : String(originalIndex);
    savedPlace.hidden = false;
    status.textContent = original.available ? "" : "Original gap unavailable. Choose a current Draft location.";
    savedDestinations.focus();
  }

  function chooseGroup(entry, opener, attached = false) {
    if (readOnly() || pending || !attached && !entry.group) return;
    cancelPlace();
    cancelSaved();
    const model = getDocument();
    const group = entry.group && model?.stashGroups?.find((item) => item.id === entry.group.id);
    const options = draftGapChoices(model).map(({ gap, label }) => ({ label, intent: { destination: gap } }));
    if ((!attached && !group) || !options.length) {
      status.textContent = "No exact Draft destination is available.";
      return;
    }
    savedChoice = { rowId: entry.rowId, groupId: group?.id,
      model, opener, kind: attached ? "place_attached_footage" : "place_stash_group", options };
    root.querySelector("[data-stash-saved-description]").textContent = attached
      ? "Move the attached footage into its own script row."
      : `Move all ${group.rowIds.length} group rows into Draft as one group.`;
    savedConfirm.textContent = attached ? "Place footage" : "Place group";
    savedConfirm.disabled = false;
    if (includeLabel) includeLabel.hidden = true;
    const placeholder = make(doc, "option", "Choose an exact Draft gap…");
    placeholder.value = "";
    savedDestinations.replaceChildren(placeholder, ...options.map(({ label }, index) => {
      const option = make(doc, "option", label);
      option.value = String(index);
      return option;
    }));
    savedDestinations.value = "";
    savedPlace.hidden = false;
    status.textContent = "";
    savedDestinations.focus();
  }

  async function placeSaved() {
    if (readOnly() || pending || !savedChoice || savedDestinations.value === "") return;
    const selection = savedChoice;
    if (selection.kind === "place_stash_group" || selection.kind === "place_attached_footage") {
      const destination = selection.options[Number(savedDestinations.value)]?.intent.destination;
      if (!destination || getDocument() !== selection.model) {
        cancelSaved();
        status.textContent = "The saved group or destination changed. Choose again.";
        focusOpener(selection.opener, selection.rowId, selection.kind);
        return;
      }
      pending = true;
      const started = generation;
      const ok = await (selection.kind === "place_attached_footage"
        ? actions.placeAttached(selection.rowId, destination, selection.model)
        : actions.placeGroup(selection.groupId, destination, selection.model));
      pending = false;
      if (generation !== started) return;
      cancelSaved();
      update();
      status.textContent = ok ? "Saved material placed in Draft." : "Placement was refused. Review saved references or script status.";
      focusOpener(selection.opener, selection.rowId, selection.kind);
      return;
    }
    const baseIntent = selection.options[Number(savedDestinations.value)]?.intent;
    const model = getDocument();
    const include = selection.includeEnabled ? Boolean(includeDescendants?.checked) : undefined;
    const intent = baseIntent && selection.includeEnabled ? captureSavedPlacement(model, selection.kind,
      selection.rowIds, baseIntent.destination, include) : baseIntent;
    if (!intent) return;
    if (selection.includeEnabled && (intent.stashSnapshot !== baseIntent.stashSnapshot ||
      intent.draftSnapshot !== baseIntent.draftSnapshot)) {
      cancelSaved();
      status.textContent = "The saved material or destination changed. Choose again.";
      focusOpener(selection.opener, selection.rowId, selection.kind);
      return;
    }
    try {
      savedPlacementCommand(getDocument(), intent);
    } catch {
      cancelSaved();
      status.textContent = "The saved material or destination changed. Choose again.";
      focusOpener(selection.opener, selection.rowId, selection.kind);
      return;
    }
    pending = true;
    const started = generation;
    const ok = await actions.placeSaved(intent);
    pending = false;
    if (generation !== started) return;
    cancelSaved();
    update();
    status.textContent = ok ? (selection.kind === "duplicate_stash_rows" ?
      "New copy placed; original kept in Stash." : "Saved material placed in Draft.") :
      "Placement not confirmed. Review saved references or script status before trying again.";
    focusOpener(selection.opener, selection.rowId, selection.kind);
  }

  async function insert(intent) {
    if (readOnly() || pending || !intent) return;
    cancelSaved();
    const current = captureStashNoteDrop(getDocument(), intent.noteRowId, intent.rowId, intent.beforeTokenId);
    if (JSON.stringify(current) !== JSON.stringify(intent)) {
      status.textContent = "The note or its receiving row changed. Choose the point again.";
      return;
    }
    pending = true;
    const started = generation;
    const ok = await actions.dropNote(intent.noteRowId, intent.rowId, intent.beforeTokenId);
    pending = false;
    if (generation !== started) return;
    if (ok) {
      cancelPlace();
      update();
      toggle.focus();
    }
    status.textContent = ok ? "Note copied into narration." : "Note was not inserted. See script status.";
  }

  async function runMutation(action, success, failure, rowId) {
    if (readOnly() || pending) return false;
    pending = true;
    const started = generation;
    const ok = await (typeof action === "function" ? action() : action);
    pending = false;
    if (generation !== started) return false;
    rendered = "";
    update();
    status.textContent = ok ? success : failure;
    if (rowId) focusOpener(null, rowId, "");
    return ok;
  }

  async function captureAudioDrop(source, location) {
    if (readOnly()) return false;
    const started = generation;
    const ok = await captureResearch(source.source, location, source.model);
    if (generation !== started) return ok;
    rendered = "";
    update();
    status.textContent = ok ? "Research item saved." : "Research item was not saved.";
    return ok;
  }

  async function placeAudio(saved, model) {
    if (readOnly() || placingAudio.has(saved.id)) return false;
    placingAudio.add(saved.id);
    const started = generation;
    let ok = false;
    try { ok = await placeResearch(saved, null, model); } finally { placingAudio.delete(saved.id); }
    if (generation !== started) return ok;
    rendered = "";
    update();
    status.textContent = ok ? "Research item placed." : "Choose current script words or caret. See script status.";
    return ok;
  }

  function openSavedEditor(entry) {
    if (!rowEditor || readOnly()) return;
    const model = getDocument();
    const group = entry.group && model?.stashGroups?.find((item) => item.id === entry.group.id);
    const rowIds = group?.rowIds ?? [entry.rowId];
    const rows = new Map((model?.stash ?? []).flatMap((bundle) => bundle.rows.map((row) => [row.id, row])));
    const members = rowIds.map((id) => rows.get(id)).filter(Boolean);
    if (members.length !== rowIds.length) {
      status.textContent = "The saved material changed. Reopen Stash and choose it again.";
      return;
    }
    rowEditor.open({ row: entry.row, members, groupId: group?.id ?? null,
      expectedRevision: model.rowEditRevision ?? 0, expectedRowIds: rowIds, onSave: actions.saveMembers });
  }

  function sectionNameForm(sectionId = null, currentTitle = "") {
    if (readOnly()) return null;
    const formNode = make(doc, "form");
    formNode.className = "stash-section-name-form";
    const field = make(doc, "input");
    field.type = "text";
    field.required = true;
    field.maxLength = 120;
    field.value = currentTitle;
    field.setAttribute("aria-label", sectionId ? "Stash section name" : "New Stash section name");
    const save = make(doc, "button", "Save");
    save.type = "submit";
    const cancel = make(doc, "button", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      formNode.remove();
      if (sectionId) { rendered = ""; update(); }
    });
    formNode.append(field, save, cancel);
    formNode.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = field.value;
      const ok = await runMutation(() => sectionId ? actions.renameSection(sectionId, title) : actions.createSection(title),
        sectionId ? "Section renamed." : "Section added.", "Section was not saved. See script status.");
      if (ok) formNode.remove();
    });
    return formNode;
  }

  function loggedRange(snapshot) {
    const range = snapshot?.loggedSelection;
    if (!Number.isFinite(range?.exportStartMs) || !Number.isFinite(range?.exportEndMs)) return "Logged range unavailable";
    return `Logged range ${(range.exportStartMs / 1000).toFixed(3)}–${(range.exportEndMs / 1000).toFixed(3)} s`;
  }

  async function previewStashClip(snapshot, opener) {
    if (!snapshot || !loadClip) {
      status.textContent = `${snapshot?.video?.title ?? "This clip"} · ${loggedRange(snapshot)} · Playback unavailable here.`;
      return;
    }
    const started = generation;
    const owner = getDocument();
    const current = () => !root.hidden && generation === started && opener?.isConnected &&
      getDocument()?.projectId === owner?.projectId && getDocument()?.id === owner?.id;
    status.textContent = `Checking ${snapshot.video.title}…`;
    try {
      const clip = await loadClip(snapshot);
      if (!current()) return;
      if (!clip) {
        status.textContent = `${snapshot.video.title} is unavailable from Research. ${loggedRange(snapshot)}. You can still place it.`;
        return;
      }
      stashPlayer.show(clip);
      playerRoot.hidden = false;
      if (opener?.isConnected) playerRoot.querySelector("[data-footage-preview-close]")?.addEventListener("click", () => opener.focus(), { once: true });
    } catch {
      if (!current()) return;
      status.textContent = `Research could not load ${snapshot.video.title}. ${loggedRange(snapshot)}. You can still place it.`;
    }
  }

  function chooseLoggedClip(options) {
    if (!readOnly() && !pending) pickClip(options);
  }

  addSection?.addEventListener("click", () => {
    const formNode = sectionNameForm();
    if (!formNode) return;
    entries.before(formNode);
    formNode.querySelector("input")?.focus();
  });
  addClip?.addEventListener("click", () => chooseLoggedClip({ sectionId: null, from: addClip }));
  hideCompleted?.addEventListener("change", () => {
    try { localStorage.setItem("vera.authoring.stash-hide-completed", String(hideCompleted.checked)); } catch { /* Current tab preference still works. */ }
    rendered = "";
    update();
  });
  textSize?.addEventListener("input", setTextSize);

  async function saveNote(rowId, text, opener) {
    const ok = await runMutation(() => actions.editNote(rowId, text), "Note saved.", "Note was not saved. See script status.");
    if (ok) { editNoteRow = null; editNoteText = null; }
    rendered = "";
    update();
    focusOpener(opener, rowId, "edit-note");
  }

  function update() {
    if (root.hidden) return;
    const sections = actions.view();
    const readonly = readOnly();
    const model = getDocument();
    form.hidden = readonly;
    if (readonly && !pending) { cancelPlace(); cancelSaved(); clearDrag(); }
    const signature = JSON.stringify([readonly, sections, model?.stashResearchItems, model?.stashResearchItems?.length ? model.rowEditRevision : null, Boolean(hideCompleted?.checked), editNoteRow, sorting()]);
    if (signature === rendered) return;
    rendered = signature;
    const previous = section.value;
    const focusedId = doc.activeElement?.closest?.("[data-stash-row-id]")?.dataset.stashRowId;
    section.replaceChildren(...sections.map((item) => {
      const option = make(doc, "option", item.title);
      option.value = item.id ?? "";
      return option;
    }));
    section.value = sections.some((item) => (item.id ?? "") === previous) ? previous : "";
    const all = sections.flatMap((item) => item.entries);
    const counts = {
      notes: all.filter((entry) => entry.kind === "note").length,
      clips: all.filter((entry) => entry.kind === "clip").length + all.filter((entry) => entry.kind === "note" && entry.row.attachedFootage?.clip).length,
      rows: all.filter((entry) => entry.kind === "row").length,
    };
    const researchItems = model?.stashResearchItems ?? [];
    const total = counts.notes + counts.clips + counts.rows + researchItems.length;
    const countLabel = (value, singular, plural) => `${value} ${value === 1 ? singular : plural}`;
    root.querySelector("[data-stash-count]").textContent = `· ${total} (${countLabel(counts.notes, "note", "notes")}, ${countLabel(counts.clips, "clip", "clips")}, ${countLabel(counts.rows, "saved row", "saved rows")}${researchItems.length ? ", " + countLabel(researchItems.length, "Research item", "Research items") : ""})`;
    if (hideCompleted) hideCompleted.disabled = readonly;
    if (addSection) addSection.disabled = readonly;
    if (addClip) addClip.disabled = readonly;
    const hiddenRows = hiddenStashRows(model, Boolean(hideCompleted?.checked));
    entries.replaceChildren(...sections.map((item) => {
      const sectionNode = make(doc, "section");
      sectionNode.dataset.stashSection = item.id ?? "";
      const heading = make(doc, "div");
      heading.className = "stash-section-heading";
      heading.append(make(doc, "h3", item.title));
      if (item.id && !readonly) {
        const rename = make(doc, "button", "Rename section");
        rename.type = "button";
        rename.addEventListener("click", () => { heading.replaceChildren(sectionNameForm(item.id, item.title)); heading.querySelector("input")?.focus(); });
        const remove = make(doc, "button", "Delete section");
        remove.type = "button";
        remove.addEventListener("click", () => void runMutation(() => actions.deleteSection(item.id),
          "Section deleted; its items moved to Unsectioned.", "Section was not deleted. See script status."));
        heading.append(rename, remove);
      }
      const addNote = make(doc, "button", `Add note to ${item.title}`);
      addNote.type = "button";
      addNote.disabled = readonly;
      addNote.addEventListener("click", () => {
        noteLocation = null;
        section.value = item.id ?? "";
        input.focus();
      });
      heading.append(addNote);
      if (item.id && !readonly) {
        const addSectionClip = make(doc, "button", `Add clip to ${item.title}`);
        addSectionClip.type = "button";
        addSectionClip.addEventListener("click", () => chooseLoggedClip({ sectionId: item.id, from: addSectionClip }));
        heading.append(addSectionClip);
      }
      const researchPickerButtons = (container, noteRowId = null) => {
        if (readonly || sorting() || !pickResearch) return;
        for (const [kind, label] of [["quote", "Add quote from Library"], ["still", "Add kept still"], ["audio", "Add audio from Library"]]) {
          const button = make(doc, "button", label);
          button.type = "button";
          button.addEventListener("click", () => pickResearch(kind,
            { sectionId: item.id, noteRowId, afterItemId: null }, button));
          container.append(button);
        }
      };
      researchPickerButtons(heading);
      const renderResearch = (saved) => {
        const card = make(doc, "div");
        card.className = "stash-research-item";
        card.dataset.stashResearchId = saved.id;
        card.dataset.stashResearchKind = saved.kind;
        card.draggable = !readonly && !sorting();
        const payload = saved.kind === "quote" ? saved.quote : saved.kind === "still" ? saved.still : saved.source;
        const roleLabel = { effects: "Sound effect", ambience: "Ambience", dialogue: "Dialogue", music: "Music" }[saved.role];
        card.append(make(doc, "strong", saved.kind === "quote" ? "Quote" : saved.kind === "still" ? "Still Image" : roleLabel));
        const content = make(doc, saved.kind === "quote" ? "blockquote" : "p",
          saved.kind === "quote" ? payload.displayText : saved.kind === "still" ? payload.title :
            payload.researchSelection?.title ?? payload.researchClipAudio?.snapshot.video.title);
        content.className = "stash-research-text";
        card.append(content);
        const credit = saved.kind === "quote" ? [payload.speakerName, payload.speakerTitle, payload.citationText].filter(Boolean).join(" · ") : saved.kind === "still" ? payload.credit : null;
        if (credit) card.append(make(doc, "p", credit));
        if (!readonly && !sorting()) {
          const action = (label, run) => {
            const button = make(doc, "button", label);
            button.type = "button";
            button.addEventListener("click", run);
            card.append(button);
          };
          action("Place at selected words or caret", () => void (saved.kind === "audio" ? placeAudio(saved, model) :
            runMutation(() => placeResearch(saved, null, model),
              "Research item placed.", "Choose current script words or caret. See script status.")));
          if (saved.kind === "quote") {
            const gapSelect = make(doc, "select");
            gapSelect.setAttribute("aria-label", "Quote destination gap");
            const gaps = draftGapChoices(model);
            gapSelect.append(...gaps.map(({ label }, index) => {
              const option = make(doc, "option", label);
              option.value = String(index);
              return option;
            }));
            card.append(gapSelect);
            action("Place quote at gap", () => {
              const gap = gaps[Number(gapSelect.value)]?.gap;
              if (gap) void runMutation(() => placeResearch(saved, gap, model), "Quote placed.", "Quote was not placed.");
            });
          }
          if (saved.noteRowId) {
            action("Detach Research item", () => void runMutation(() => actions.moveResearch(saved.id,
              { sectionId: item.id, noteRowId: null, afterItemId: null }, model), "Research item detached.", "Item was not detached."));
          } else {
            const notes = item.entries.filter((entry) => entry.kind === "note");
            if (notes.length) {
              const noteSelect = make(doc, "select");
              noteSelect.setAttribute("aria-label", "Attach Research item to note");
              noteSelect.append(...notes.map((entry) => {
                const option = make(doc, "option", entry.row.text);
                option.value = entry.rowId;
                return option;
              }));
              card.append(noteSelect);
              action("Attach to note", () => void runMutation(() => actions.moveResearch(saved.id,
                { sectionId: item.id, noteRowId: noteSelect.value, afterItemId: null }, model), "Research item attached.", "Item was not attached."));
            }
          }
          action("Delete Research item", () => void runMutation(() => actions.deleteResearch(saved.id, model),
            "Research item deleted.", "Item was not deleted."));
          card.addEventListener("dragstart", (event) => {
            if (!event.dataTransfer || event.target.closest("button, select")) return;
            event.stopPropagation();
            startResearchDrag?.(event, saved, model);
          });
        }
        return card;
      };
      sectionNode.append(heading);
      const list = make(doc, "ul");
      list.dataset.stashDropSection = item.id ?? "";
      const parents = new Map(item.entries.map((entry) => [entry.rowId, entry.parentRowId]));
      for (const entry of item.entries) {
        if (entry.group && entry.group.index > 0) continue;
        if (hiddenRows.has(entry.rowId)) continue;
        const li = make(doc, "li");
        li.dataset.stashRowId = entry.rowId;
        li.dataset.stashKind = entry.kind;
        li.dataset.parentRowId = entry.parentRowId ?? "";
        if (entry.group) li.dataset.stashGroupId = entry.group.id;
        let depth = 0;
        for (let parent = entry.parentRowId; parent && depth < item.entries.length; parent = parents.get(parent)) depth++;
        li.style.setProperty("--stash-depth", String(Math.min(depth, 5)));
        const row = entry.row;
        const label = row.text ?? row.title ?? row.researchClip?.video?.title ?? row.researchClip?.title ?? "Saved visual";
        const actionButton = (kind, caption) => {
          const button = make(doc, "button", caption);
          button.type = "button";
          button.dataset.savedAction = kind;
          button.setAttribute("aria-label", `${caption}: ${label}`);
          button.addEventListener("click", () => chooseSaved(entry, kind, button));
          li.append(button);
        };
        if (entry.kind === "note") {
          const check = make(doc, "input");
          check.type = "checkbox";
          check.checked = row.stashChecklist?.completed === true;
          check.disabled = readonly;
          check.setAttribute("aria-label", `${check.checked ? "Mark incomplete" : "Mark complete"}: ${label}`);
          check.addEventListener("change", () => void runMutation(() => actions.setCompletion(entry.rowId, check.checked),
            check.checked ? "Note completed." : "Note reopened.", "Completion was not saved. See script status.", entry.rowId));
          const checkLabel = make(doc, "label");
          checkLabel.className = "stash-note-check";
          const noteText = make(doc, "span", label);
          noteText.className = "stash-entry-text";
          checkLabel.append(check, noteText);
          li.classList.toggle("stash-entry--completed", check.checked);
          li.append(checkLabel);
          if (!readonly) {
            const placeNote = make(doc, "button", "Insert into narration…");
            placeNote.type = "button";
            placeNote.setAttribute("aria-label", `Place note ${label} in script`);
            placeNote.addEventListener("click", () => choose(entry.rowId, placeNote));
            li.append(placeNote);
            const addChild = make(doc, "button", "Add child note");
            addChild.type = "button";
            addChild.addEventListener("click", () => {
              noteLocation = { sectionId: item.id, parentRowId: entry.rowId, afterRowId: null };
              section.value = item.id ?? "";
              input.focus();
              status.textContent = `Adding a note under “${label}”.`;
            });
            li.append(addChild);
            const edit = make(doc, "button", "Edit note");
            edit.type = "button";
            edit.dataset.savedAction = "edit-note";
            edit.addEventListener("click", () => { editNoteRow = entry.rowId; editNoteText = null; rendered = ""; update(); entries.querySelector(`[data-stash-row-id="${entry.rowId}"] textarea`)?.focus(); });
            li.append(edit);
          }
        } else {
          li.append(make(doc, "span", entry.kind === "clip" ? "Clip · " : "Saved row · "));
          const savedText = make(doc, "span", label);
          savedText.className = "stash-entry-text";
          li.append(savedText);
        }
        if (entry.group?.index === 0) {
          li.append(make(doc, "span", `Saved group · ${entry.group.size} rows`));
          const members = item.entries.filter((candidate) => candidate.group?.id === entry.group.id);
          const memberList = make(doc, "ul");
          memberList.dataset.stashGroupMembers = entry.group.id;
          for (const member of members) {
            const memberRow = make(doc, "li", member.row.text ?? member.row.title ?? member.row.researchClip?.title ?? "Saved row");
            memberRow.dataset.stashGroupMemberId = member.rowId;
            memberList.append(memberRow);
          }
          li.append(memberList);
          if (!readonly) {
            const editGroup = make(doc, "button", "Edit group…");
            editGroup.type = "button";
            editGroup.addEventListener("click", () => openSavedEditor(entry));
            li.append(editGroup);
            const placeGroup = make(doc, "button", "Place group in script…");
            placeGroup.type = "button";
            placeGroup.dataset.savedAction = "place_stash_group";
            placeGroup.addEventListener("click", () => chooseGroup(entry, placeGroup));
            li.append(placeGroup);
          }
        } else if (!entry.group && entry.kind !== "note" && !readonly) {
          const editRow = make(doc, "button", "Edit saved row…");
          editRow.type = "button";
          editRow.addEventListener("click", () => openSavedEditor(entry));
          li.append(editRow);
        }
        if (editNoteRow === entry.rowId && entry.kind === "note") {
          const editForm = make(doc, "form");
          editForm.className = "stash-note-edit";
          const editor = make(doc, "textarea");
          editor.value = editNoteText ?? row.text ?? "";
          editor.addEventListener("input", () => { editNoteText = editor.value; });
          editor.rows = 3;
          editor.setAttribute("aria-label", `Edit note: ${label}`);
          const save = make(doc, "button", "Save note");
          save.type = "submit";
          const cancel = make(doc, "button", "Cancel");
          cancel.type = "button";
          cancel.addEventListener("click", () => { editNoteRow = null; editNoteText = null; rendered = ""; update(); focusOpener(null, entry.rowId, "edit-note"); });
          editForm.append(editor, save, cancel);
          editForm.addEventListener("submit", (event) => { event.preventDefault(); void saveNote(entry.rowId, editor.value, null); });
          editForm.addEventListener("keydown", (event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") event.stopPropagation(); });
          li.append(editForm);
        }
        if (entry.kind === "note" && row.attachedFootage?.clip) {
          const clip = row.attachedFootage.clip;
          const clipSnapshot = clip.researchClip;
          const strip = make(doc, "div", `Attached footage · ${clipSnapshot?.video?.title ?? clip.payload?.displayName ?? "Saved clip"} · ${loggedRange(clipSnapshot)}`);
          strip.className = "stash-attached-footage";
          strip.draggable = !readonly;
          li.append(strip);
          if (clipSnapshot) {
            const preview = make(doc, "button", "Preview attached footage");
            preview.type = "button";
            preview.addEventListener("click", () => void previewStashClip(clipSnapshot, preview));
            li.append(preview);
          }
          if (!readonly) {
            const replace = make(doc, "button", "Choose logged clip…");
            replace.type = "button";
            replace.addEventListener("click", () => chooseLoggedClip({ noteRowId: entry.rowId, from: replace }));
            li.append(replace);
            const placeClip = make(doc, "button", "Place attached footage…");
            placeClip.type = "button";
            placeClip.dataset.savedAction = "place_attached_footage";
            placeClip.addEventListener("click", () => chooseGroup(entry, placeClip, true));
            li.append(placeClip);
            const detach = make(doc, "button", "Detach footage");
            detach.type = "button";
            detach.addEventListener("click", () => void runMutation(() => actions.detachFootage(entry.rowId),
              "Footage detached to Stash.", "Footage was not detached. See script status.", entry.rowId));
            li.append(detach);
          }
        } else if (entry.kind === "note" && !readonly) {
          const attach = make(doc, "button", "Choose logged clip…");
          attach.type = "button";
          attach.addEventListener("click", () => chooseLoggedClip({ noteRowId: entry.rowId, from: attach }));
          li.append(attach);
        } else if (entry.kind === "clip" && row.researchClip) {
          li.append(make(doc, "span", `${loggedRange(row.researchClip)} · `));
          const preview = make(doc, "button", "Preview clip");
          preview.type = "button";
          preview.addEventListener("click", () => void previewStashClip(row.researchClip, preview));
          li.append(preview);
        }
        if (entry.kind === "note") {
          const researchStrip = make(doc, "div");
          researchStrip.className = "stash-research-attachments";
          researchStrip.dataset.stashResearchNote = entry.rowId;
          researchStrip.append(make(doc, "span", "Research attachments"));
          for (const saved of researchItems.filter((saved) => saved.noteRowId === entry.rowId)) {
            researchStrip.append(renderResearch(saved));
          }
          researchPickerButtons(researchStrip, entry.rowId);
          li.append(researchStrip);
        }
        const origin = make(doc, "span", `Original Draft: ${entry.originalDraft.label} · ${entry.originalDraft.available ? "Original gap available" : "Choose a current gap"}`);
        origin.className = "stash-entry-origin";
        if (entry.kind !== "note" || entry.originalDraft.gap) li.append(origin);
        if (!readonly) {
          if (!entry.group && entry.kind === "note") actionButton("place_stash_rows", "Place in script…");
          else if (!entry.group && entry.kind !== "note") {
            const needsPlacement = entry.kind !== "row" || entry.parentRowId !== null || entry.hasDescendants || Boolean(entry.group);
            actionButton(needsPlacement ? "place_stash_rows" : "restore_stash_rows", needsPlacement ? "Place in script…" : "Restore…");
            if (!entry.group && !sorting()) actionButton("duplicate_stash_rows", "Duplicate as new…");
          }
          const controls = make(doc, "div");
          controls.className = "stash-outline-controls";
          const groupIds = entry.group ? model.stashGroups?.find((group) => group.id === entry.group.id)?.rowIds ?? [] : [];
          const movingIds = groupIds.length ? groupIds : [entry.rowId];
          const first = item.entries.findIndex((candidate) => candidate.rowId === movingIds[0]);
          const sibling = (candidate) => candidate?.parentRowId === entry.parentRowId && !movingIds.includes(candidate.rowId);
          const previous = [...item.entries.slice(0, Math.max(0, first))].reverse().find(sibling);
          const next = item.entries.slice(first + movingIds.length).find(sibling);
          const prevPrev = previous && [...item.entries.slice(0, item.entries.indexOf(previous))].reverse().find(sibling);
          const move = (caption, destination) => {
            const button = make(doc, "button", caption);
            button.type = "button";
            button.disabled = !destination;
            button.addEventListener("click", () => destination && void runMutation(() => actions.moveOutline(entry.rowId, destination),
              "Stash order updated.", "Stash order was not changed. See script status.", entry.rowId));
            controls.append(button);
          };
          move("Move up", previous ? { sectionId: item.id, parentRowId: entry.parentRowId, afterRowId: prevPrev?.rowId ?? null } : null);
          move("Move down", next ? { sectionId: item.id, parentRowId: entry.parentRowId, afterRowId: next.rowId } : null);
          const parent = entry.parentRowId && item.entries.find((candidate) => candidate.rowId === entry.parentRowId);
          move("Move out", parent ? { sectionId: item.id, parentRowId: parent.parentRowId, afterRowId: parent.rowId } : null);
          const previousNote = [...item.entries.slice(0, Math.max(0, first))].reverse().find((candidate) =>
            candidate.kind === "note" && candidate.parentRowId === entry.parentRowId && !movingIds.includes(candidate.rowId));
          move("Nest under previous note", previousNote ? { sectionId: item.id, parentRowId: previousNote.rowId, afterRowId: null } : null);
          const remove = make(doc, "button", entry.group ? "Delete group" : "Delete saved item");
          remove.type = "button";
          const attachedClip = row.attachedFootage?.clip;
          const attachedTitle = attachedClip?.researchClip?.video?.title ?? attachedClip?.payload?.displayName;
          remove.addEventListener("click", () => void runMutation(() => actions.deleteSaved(entry.rowId),
            attachedTitle ? `Deleted note and ${attachedTitle} from Stash.` : "Deleted from Stash.",
            "The item was not deleted. See script status."));
          controls.append(remove);
          li.append(controls);
        }
        li.draggable = !readonly;
        list.append(li);
      }
      sectionNode.append(list);
      for (const saved of researchItems.filter((saved) => saved.sectionId === item.id && saved.noteRowId === null)) {
        sectionNode.append(renderResearch(saved));
      }
      return sectionNode;
    }));
    if (focusedId && !chosen && !savedChoice) {
      const focused = [...entries.querySelectorAll("[data-stash-row-id]")].find((item) => item.dataset.stashRowId === focusedId);
      (focused?.querySelector("button, input") ?? toggle).focus();
    }
  }

  function target(event) {
    if (!drag || root.hidden || ![...(event.dataTransfer?.types ?? [])].includes(dragType)) return null;
    const model = getDocument();
    if (model?.projectId !== drag.projectId) return null;
    const editor = event.target.closest?.("[data-narration-editor]");
    const rowId = editor?.closest("[data-row-id]")?.dataset.rowId;
    const row = model.activeDraft.blocks.find((item) => item.id === rowId);
    if (!editor || row?.type !== "narration" || editor.textContent !== row.text) return null;
    const tokens = interiorTokens(row);
    // The browser resolves the pointer to the actual text offset (including
    // wrapped lines and UTF-16). Snap that caret to the nearest interior gap.
    const caret = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (!caret || !editor.contains(caret.startContainer) || !tokens.length) return null;
    const prefix = caret.cloneRange();
    prefix.selectNodeContents(editor);
    prefix.setEnd(caret.startContainer, caret.startOffset);
    const offset = prefix.toString().length;
    const token = tokens.reduce((best, candidate) =>
      Math.abs(candidate.startOffset - offset) < Math.abs(best.startOffset - offset) ? candidate : best);
    const intent = captureStashNoteDrop(model, drag.id, rowId, token.id);
    const rect = intent && caretRect(editor, token.startOffset);
    return rect && intent.noteSnapshot === drag.snapshot ? { intent, rect } : null;
  }

  function drawLine(rect, y = rect.top) {
    marker.hidden = false;
    Object.assign(marker.style, { left: `${rect.left}px`, top: `${y}px`, width: `${rect.width}px`, height: "3px" });
  }

  function scriptDestination(event) {
    if (!drag || drag.model !== getDocument() || !event.dataTransfer?.types.includes(itemDragType)) return null;
    const selected = selectedDropTarget(event);
    if (!sorting() && !drag.attached && !drag.entry.group && drag.entry.row.type === "visual_only" &&
        !drag.entry.row.clearedNarration && !drag.entry.row.additionalVisuals?.length &&
        selected?.hit && selected.source.panel === "stash-panel") {
      if (!selected.placement || selected.source.node.dataset.stashRowId !== drag.id) return null;
      return { rowId: selected.placement.rowId, selectedDrop: selected.snapshot };
    }
    let divider = event.target.closest?.("[data-row-gap]");
    const targetRow = event.target.closest?.(".script-row");
    if (!divider && targetRow) {
      const box = targetRow.getBoundingClientRect();
      if (event.clientY <= box.top + 8 && targetRow.previousElementSibling?.matches("[data-row-gap]")) {
        divider = targetRow.previousElementSibling;
      } else if (event.clientY >= box.bottom - 8 && targetRow.nextElementSibling?.matches("[data-row-gap]")) {
        divider = targetRow.nextElementSibling;
      }
    }
    if (divider && script.contains(divider)) {
      const gap = { sectionId: divider.dataset.sectionId || null,
        afterRowId: divider.dataset.afterRowId || null, beforeRowId: divider.dataset.beforeRowId || null };
      return { node: divider, gap, include: !event.altKey };
    }
    if (drag.attached) return null;
    const cell = event.target.closest?.(".visuals-cell");
    const rowId = cell?.closest(".script-row")?.dataset.rowId;
    const row = drag.model.activeDraft.blocks.find((item) => item.id === rowId);
    if (!drag.entry.group && drag.entry.row.type === "visual_only" && !drag.entry.row.clearedNarration &&
        !drag.entry.row.additionalVisuals?.length && cell && row?.type === "narration" &&
        row.state === "active" && !row.plainDirection && row.primaryVisualSequence && row.tokens.some((word) => word.spoken !== false)) {
      const card = event.target.closest?.(".visual-card");
      const rect = card?.getBoundingClientRect();
      return { node: cell, rowId, y: rect && (event.clientY < (rect.top + rect.bottom) / 2 ? rect.top : rect.bottom) };
    }
    const inline = target(event);
    return inline ? { intent: inline.intent, rect: inline.rect } : null;
  }

  function stashDestination(event, source) {
    const sectionNode = event.target.closest?.("[data-stash-section]");
    if (!sectionNode || !entries.contains(sectionNode)) return null;
    const sectionId = sectionNode.dataset.stashSection || null;
    const group = actions.view().find((item) => item.id === sectionId);
    if (!group) return null;
    const item = event.target.closest?.("[data-stash-row-id]");
    const targetEntry = group.entries.find((entry) => entry.rowId === item?.dataset.stashRowId);
    const box = (item ?? sectionNode.querySelector("ul")).getBoundingClientRect();
    const fraction = box.height ? (event.clientY - box.top) / box.height : 0;
    const inside = targetEntry?.kind === "note" && fraction >= 0.25 && fraction <= 0.75;
    if (inside && source?.entry.kind === "clip" && event.target.closest(".stash-attached-footage")) {
      return { box, y: box.bottom, attachTo: targetEntry.rowId, replace: Boolean(targetEntry.row.attachedFootage) };
    }
    const parentRowId = inside ? targetEntry.rowId : targetEntry?.parentRowId ?? null;
    const siblings = group.entries.filter((entry) => entry.parentRowId === parentRowId);
    const index = inside || !targetEntry ? siblings.length : siblings.findIndex((entry) => entry.rowId === targetEntry.rowId);
    const before = !inside && targetEntry && fraction < 0.5;
    const size = !inside && targetEntry?.group ? targetEntry.group.size : 1;
    const position = before ? index : Math.min(index + size, siblings.length);
    return { box, y: before ? box.top : box.bottom, destination: { sectionId, parentRowId,
      afterRowId: siblings[position - 1]?.rowId ?? null, beforeRowId: siblings[position]?.rowId ?? null } };
  }

  function stashInput(event) {
    if (root.hidden || readOnly() || pending || !event.dataTransfer) return null;
    if (drag && drag.model === getDocument() && event.dataTransfer.types.includes(itemDragType)) {
      return { inside: drag };
    }
    const source = getScriptDrag();
    if (!source || source.snapshot !== getDocument() || !event.dataTransfer.types.includes(
      source.kind === "rows" ? scriptRowsDragType : scriptVisualDragType)) return null;
    return { outside: source };
  }

  const libraryResearchType = "application/x-vera-library-stash-research";
  const savedResearchType = "application/x-vera-saved-research";
  const researchDrop = (event) => {
    const source = getResearchDrag?.();
    if (!source || source.model !== getDocument() || readOnly() || sorting() || pending || root.hidden) return null;
    const types = event.dataTransfer?.types ?? [];
    const saved = types.includes(savedResearchType);
    if (!saved && !types.includes(libraryResearchType)) return null;
    const sectionNode = event.target.closest?.("[data-stash-section]");
    if (!sectionNode) return null;
    const note = event.target.closest?.("[data-stash-research-note]");
    const sectionId = sectionNode.dataset.stashSection || null;
    const noteRowId = note?.dataset.stashResearchNote ?? null;
    const targetCard = event.target.closest?.("[data-stash-research-id]");
    const siblings = (source.model.stashResearchItems ?? []).filter((item) =>
      item.sectionId === sectionId && item.noteRowId === noteRowId && (!saved || item.id !== source.source.id));
    const targetIndex = siblings.findIndex((item) => item.id === targetCard?.dataset.stashResearchId);
    const box = targetCard?.getBoundingClientRect();
    const after = targetIndex >= 0 ? targetIndex - (event.clientY < (box.top + box.bottom) / 2 ? 1 : 0) : siblings.length - 1;
    const location = { sectionId, noteRowId, afterItemId: siblings[after]?.id ?? null };
    return { source, saved, location, node: note ?? sectionNode };
  };
  entries.addEventListener("dragover", (event) => {
    const next = researchDrop(event);
    researchPreview = next;
    if (!next) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.dataTransfer.dropEffect = next.saved ? "move" : "copy";
    drawLine(next.node.getBoundingClientRect());
  });
  entries.addEventListener("drop", (event) => {
    const next = researchDrop(event);
    if (!next || !researchPreview || researchPreview.source !== next.source ||
        JSON.stringify(researchPreview.location) !== JSON.stringify(next.location)) return;
    const { source, saved, location } = next;
    const type = saved ? savedResearchType : libraryResearchType;
    if (event.dataTransfer.getData(type) !== (saved ? source.source.id : source.source.itemId)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearDrag();
    // Library audio prepares outside the edit queue for minutes; it must not hold the
    // panel-wide guard. Identical captures already share one run (captureLibraryResearch).
    if (!saved && (source.source.kind === "audio" || source.source.kind === "clip_audio")) {
      void captureAudioDrop(source, location);
      return;
    }
    void runMutation(() => saved ? actions.moveResearch(source.source.id, location, source.model) :
      captureResearch(source.source, location, source.model), "Research item saved.", "Research item was not saved.");
  });
  entries.addEventListener("dragstart", (event) => {
    const item = event.target.closest?.("[data-stash-row-id]");
    if (!item || readOnly() || pending || !event.dataTransfer || event.target.closest("button, input, textarea, select")) return;
    const entry = actions.view().flatMap((section) => section.entries).find((itemEntry) => itemEntry.rowId === item.dataset.stashRowId);
    if (!entry) return;
    const model = getDocument();
    const attached = Boolean(event.target.closest(".stash-attached-footage"));
    drag = { id: entry.rowId, entry, model, attached, projectId: model.projectId, snapshot: JSON.stringify(entry.row) };
    event.dataTransfer.setData(itemDragType, entry.rowId);
    if (entry.kind === "note" && !attached) event.dataTransfer.setData(dragType, entry.rowId);
    event.dataTransfer.effectAllowed = entry.kind === "note" && !attached ? "copyMove" : "move";
    event.dataTransfer.setDragImage(event.target.closest(".stash-attached-footage") ?? item, -12, -12);
    item.classList.add("stash-entry--dragging");
  });
  doc.addEventListener("dragend", clearDrag);
  entries.addEventListener("dragover", (event) => {
    const input = stashInput(event);
    stashTarget = input && stashDestination(event, input.inside);
    if (stashTarget && input.inside && !input.inside.attached && !stashTarget.attachTo) {
      try { stashOutlineMoveCommand(input.inside.model, input.inside.id, stashTarget.destination); }
      catch { stashTarget = null; }
    }
    marker.hidden = !stashTarget;
    if (!stashTarget) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    drawLine(stashTarget.box, stashTarget.y);
  });
  entries.addEventListener("dragleave", (event) => {
    if (!entries.contains(event.relatedTarget)) { marker.hidden = true; researchPreview = null; }
  });
  entries.addEventListener("drop", (event) => {
    const input = stashInput(event);
    const next = input && stashDestination(event, input.inside);
    const key = (target) => JSON.stringify([target?.destination, target?.attachTo, target?.replace]);
    const valid = next && stashTarget && key(next) === key(stashTarget);
    clearDrag();
    clearScriptDrag();
    if (!valid) return;
    event.preventDefault();
    const { inside, outside } = input;
    const destination = next.destination;
    const action = inside?.attached
      ? () => actions.detachFootage(inside.id, destination, inside.model)
      : inside ? next.attachTo
      ? () => actions.attachFootage(next.attachTo, inside.id, next.replace)
      : () => actions.moveOutline(inside.id, destination)
      : outside.kind === "visual"
        ? () => actions.stashVisual(outside.rowId, outside.slotId, destination, outside.snapshot)
        : outside.rowIds.length > 1
          ? () => actions.stashGroup(outside.rowIds, destination.sectionId, destination.parentRowId, destination.afterRowId)
          : () => actions.stashRows(outside.rowIds, destination, outside.snapshot);
    void runMutation(action, "Stash updated.", "The drop was not saved. See script status.");
  });

  script.addEventListener("dragover", (event) => {
    if (!drag || root.hidden || readOnly() || pending) return;
    const next = scriptDestination(event);
    marker.hidden = !next || Boolean(next.selectedDrop);
    preview = next ? { gap: next.gap, rowId: next.rowId, intent: next.intent, selectedDrop: next.selectedDrop } : null;
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = drag.entry.kind === "note" && !drag.attached ? "copy" : "move";
    if (next.selectedDrop) return; // Shared range overlay owns this cue.
    if (next.rect) {
      Object.assign(marker.style, { left: `${next.rect.x}px`, top: `${next.rect.y}px`, width: "3px", height: `${next.rect.height}px` });
    } else drawLine(next.node.getBoundingClientRect(), next.y || undefined);
  }, true);
  script.addEventListener("dragleave", (event) => {
    if (!script.contains(event.relatedTarget)) marker.hidden = true;
  });
  script.addEventListener("drop", (event) => {
    if (!drag || root.hidden || readOnly() || pending || !event.dataTransfer?.types.includes(itemDragType)) return;
    const source = drag;
    const next = scriptDestination(event);
    const exact = next && event.dataTransfer.getData(itemDragType) === source.id &&
      JSON.stringify(preview) === JSON.stringify({ gap: next.gap, rowId: next.rowId, intent: next.intent, selectedDrop: next.selectedDrop });
    clearDrag();
    if (!exact) return;
    event.preventDefault();
    event.stopPropagation();
    if (next.intent) void insert(next.intent);
    else if (next.selectedDrop) void runMutation(() => actions.insertStashVisual(
      source.id, next.rowId, crypto.randomUUID(), source.model, next.selectedDrop),
      "Visual attached to the selected words.", "The visual could not be attached. See script status.");
    else if (next.rowId) void runMutation(() => actions.insertStashVisual(source.id, next.rowId, crypto.randomUUID(), source.model),
      "Visual moved to the script. Choose Attach to words to set its range.", "The visual could not be moved. See script status.");
    else if (source.attached) void runMutation(() => actions.placeAttached(source.id, next.gap, source.model),
      "Attached footage moved to its own row.", "The footage could not be placed. See script status.");
    else if (source.entry.group) void runMutation(() => actions.placeGroup(source.entry.group.id, next.gap, source.model),
      "Group moved to the script.", "The group could not be placed. See script status.");
    else {
      const intent = captureSavedPlacement(source.model, "place_stash_rows", [source.id], next.gap, next.include);
      if (intent) void runMutation(() => actions.placeSaved(intent),
        source.entry.kind === "note" ? "Note copied as spoken text." : "Saved material moved to the script.",
        "The item could not be placed. See script status.");
    }
  }, true);
  toggle.addEventListener("click", () => root.hidden ? open() : close());
  root.querySelector("[data-stash-close]").addEventListener("click", () => close());
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (savedChoice) {
        const { opener, rowId, kind } = savedChoice;
        cancelSaved();
        focusOpener(opener, rowId, kind);
      } else if (chosen) { const opener = chosen.opener; cancelPlace(); opener.focus(); }
      else close();
    }
    // Native text Undo belongs to the unsaved note field, not the script.
    if (event.target === input && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") event.stopPropagation();
  });
  section.addEventListener("change", () => { noteLocation = null; });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (readOnly() || pending || !input.value.trim()) return;
    pending = true;
    const text = input.value;
    const started = generation;
    const startedReset = draftResetGeneration;
    const { projectId, id: documentId } = getDocument() ?? {};
    const ok = await actions.addNote(text, noteLocation ?? { sectionId: section.value || null });
    pending = false;
    const current = getDocument();
    // A dismissal hides transient feedback, not the submitted draft. A reset
    // or a different document, however, owns a new draft even with equal text.
    if (ok && draftResetGeneration === startedReset && current &&
      current.projectId === projectId && current.id === documentId && input.value === text) {
      input.value = "";
      noteLocation = null;
    }
    if (generation !== started) return;
    if (ok) update();
    status.textContent = ok ? "Note added." : "Note was not saved. See script status.";
  });
  includeDescendants?.addEventListener("change", describeSavedPlacement);
  savedPlace.addEventListener("submit", (event) => {
    event.preventDefault();
    void placeSaved();
  });
  root.querySelector("[data-stash-saved-cancel]").addEventListener("click", () => {
    if (!savedChoice) return;
    const { opener, rowId, kind } = savedChoice;
    cancelSaved();
    focusOpener(opener, rowId, kind);
  });
  place.addEventListener("submit", (event) => {
    event.preventDefault();
    if (chosen) void insert(choices[Number(destinations.value)]?.intent);
  });
  root.querySelector("[data-stash-cancel]").addEventListener("click", () => {
    const opener = chosen?.opener;
    cancelPlace();
    opener?.focus();
  });
  return { open, close, update };
}
