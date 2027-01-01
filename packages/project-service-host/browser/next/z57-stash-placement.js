import { condition, markUnavailable } from "./unavailable-control.js";
// DF-57: inline Stash item menu and modal destination picker. All choices and
// captured write intent come from the saved model; only the edit controller writes.
import * as menuTemplate from "./z57-stash-menu.generated.js";
import * as itemTemplate from "./z57-stash-item.generated.js";
import * as scrimTemplate from "./z57-place-scrim.generated.js";
import * as dialogTemplate from "./z57-place-dialog.generated.js";
import * as gapTemplate from "./z57-place-gap.generated.js";
import * as headingTemplate from "./z57-place-heading.generated.js";
import { createPlacementChooser, filterChoices, placementIntent, placementFocus, stashMenuItems, stashActionBasis, stashSectionDestination, stashPreviewRow } from "./z57-placement-model.js";

import { createStashActions, documentStashSnapshot } from "../stash-actions.js";
import { sameExtraSource } from "./z68-extras-model.js";
import { clipPlayerShell, mountStashClipPlayer, positionClipPlayer } from "./z55-library-player.js";
import { playedRange } from "./z36-range-model.js";
import { mountVerifiedFootagePlayer } from "../footage-player.js";
import { plainResearchCard } from "../plain-research-card.js";
import { plainPreviewUnavailable } from "../research-panel.js";

/** The logged clip cut down to the part this saved item plays, so the player plays the writer's own trim. */
export function playedClip(clip, row) {
  const { startMs, endMs } = playedRange({ pin: row.researchClip, binding: row.frameBinding ?? null,
    range: row.visualOnlyTiming?.selectedSourceRange ?? null });
  return { ...clip, selection: { ...clip.selection, exportStartMs: startMs, exportEndMs: endMs } };
}

// Direct Restore is a captured choice just like a placement dialog. Never
// derive its destination again on a later head or dispatch in read-only mode.
// `updates` are the changed Research ranges the writer chose; they are saved with the placement.
export async function restoreExtra(edits, intent, item, updates = [], source) {
  if (!edits?.writable || !intent || !item || intent.rowIds[0] !== item.id) return { ok: false };
  const label = "Restore " + item.sum, focus = {
    undoFocus: { selector: '[data-xrestore=' + JSON.stringify(item.id) + ']' },
    after: { selector: '[data-rowmenu=' + JSON.stringify(["restore_visual_cue", "restore_quote_cue"].includes(intent.kind) ? intent.cue.rowId : item.id) + ']' },
  };
  if (intent.kind === "restore_quote_cue") return edits.restoreQuoteCue(intent, source, label, focus);
  if (intent.kind === "restore_visual_cue") return edits.restoreCue(intent, updates, label, focus);
  return updates.length ? edits.rangePlacement(updates, intent, label, focus) : edits.placement(intent, label, focus);
}

export function renderStashMenu(document, viewport, trigger, items) {
  const menu = menuTemplate.instantiate(document, viewport, {
    "0:data-smenu": trigger.getAttribute("data-more"),
    "0:aria-label": trigger.getAttribute("aria-label"),
  });
  const level = Number(trigger.closest("[data-sitem]").getAttribute("aria-level"));
  menu.style.marginLeft = (16 + Math.min(Math.max(0, level - 1), 2) * 10) + "px";
  for (const action of items) {
    const button = itemTemplate.instantiate(document, viewport, {
      "0:data-sact": action.key, "0.0.0.0:text": action.label,
    });
    button.setAttribute("data-audit-operation", String(!!action.operation));
    // Unsupported actions retain their design labels but are never dispatched.
    button.setAttribute("aria-disabled", String(!action.wired));
    if (!action.wired && action.reason) button.setAttribute("title", action.reason);
    else if (!action.wired) markUnavailable(button, "data-z57-unwired", condition("stash.menu.no-operation"));
    menu.append(button);
  }
  return menu;
}

const selector = '[data-cmt-stash] [data-more]:not([data-z44-unwired]):not([data-z68-unwired]):not([data-z68-menu])';
const previewMarkers = ["data-clipopen", "data-footthumb", "data-foottitle"];
const previewSelector = previewMarkers.map(marker => "[data-cmt-stash] button[" + marker + "]").join(", ");
function previewIntent(button) {
  if (!button || button.disabled || button.hasAttribute("data-z44-unwired") ||
      button.hasAttribute("data-z44-readonly-content")) return null;
  const marker = previewMarkers.find(name => button.hasAttribute(name));
  const ownerId = marker && button.getAttribute(marker);
  const clipId = button.getAttribute("data-z44-preview-row");
  const identity = button.getAttribute("data-z44-preview-identity");
  if (!ownerId || !clipId || !identity || button.closest("[data-sitem]")?.getAttribute("data-sitem") !== ownerId) return null;
  return { marker, ownerId, clipId, identity, kind: marker === "data-clipopen" ? "clip" : "attachment" };
}
function findPreview(host, intent) {
  return [...host.querySelectorAll(previewSelector)].find(button => {
    const live = previewIntent(button);
    return live && live.marker === intent.marker && live.ownerId === intent.ownerId &&
      live.clipId === intent.clipId && live.identity === intent.identity;
  });
}
const editBodySelector = '[data-cmt-stash] button[data-open]:not([data-z44-unwired]):not([data-z44-readonly-content])';
function editBodyId(button) {
  const id = button?.getAttribute("data-open");
  return id && !button.disabled && !button.hasAttribute("data-z44-unwired") &&
    !button.hasAttribute("data-z44-readonly-content") && button.closest("[data-sitem]")?.getAttribute("data-sitem") === id ? id : null;
}
const findEditBody = (host, id) => [...host.querySelectorAll(editBodySelector)].find(button => editBodyId(button) === id);
// The edits controller is shared across mounts. Its session identity changes
// when a writer is attached; recovery must stay with the originating writer.
export function retainSavedRowText(edits, identity, projectId, documentId, current, text) {
  const model = edits.state()?.document;
  if (!current() || !identity || edits.sessionIdentity !== identity ||
      model?.projectId !== projectId || model?.id !== documentId || typeof edits.retain !== "function") return false;
  edits.retain(text);
  return true;
}

const directRestoreSelector = '[data-z68-extras] [data-xrestore]:not([data-z68-unwired]), [data-z68-extras] [data-z68-menu]';
const findTrigger = (host, id) => [...host.querySelectorAll(selector)].find(el => el.getAttribute("data-more") === id);
const html = (document, tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

// Each text and attribute slot is explicitly bound. The source sample is never
// used as live content. The radiogroup is a lift boundary with repeated choices.
function templateValues(template, viewport, resolve) {
  return Object.fromEntries(template.variants[viewport].slots.map(slot => {
    const value = resolve(slot);
    if (value === undefined) throw Error("Unknown Stash placement binding: " + slot.key);
    return [slot.key, String(value)];
  }));
}

export function renderPlacementDialog(document, viewport, chooser) {
  const title = "Place in script";
  const scrim = scrimTemplate.instantiate(document, viewport, {});
  // These paths are the static source chrome and the dynamic source/count
  // fields. Radio choices are separately instantiated from the same archive.
  const dialog = dialogTemplate.instantiate(document, viewport, templateValues(dialogTemplate, viewport, slot => {
    const { key, kind } = slot;
    if (kind === "data-place" || kind === "data-incl" || kind === "data-placecount" ||
        kind === "data-placeq" || kind === "data-placecancel" || kind === "data-placego") return "1";
    if (kind === "aria-label") return key.startsWith("0:") ? title :
      key.startsWith("0.1.") ? "Filter destinations by row or section text" : "Where in the script";
    if (kind === "aria-modal") return "true";
    if (kind === "placeholder") return "Filter destinations";
    if (kind === "value") return "";
    if (kind === "aria-disabled") return "false";
    if (kind === "text") {
      if (key.startsWith("0.0.0.")) return title;
      if (key.startsWith("0.0.1.")) return chooser.source;
      if (key.startsWith("0.0.2.")) return "Include items below";
      if (key.startsWith("0.0.3.")) return chooser.withChildren.label;
      if (key.startsWith("0.3.0.")) return "Cancel";
      if (key.startsWith("0.3.1.")) return "Place here";
    }
    return undefined;
  }));
  const include = dialog.querySelector("[data-incl]");
  if (!chooser.includeEnabled) include?.closest("label").remove();
  else { include.disabled = false; include.checked = true; }
  const search = dialog.querySelector("[data-placeq]");
  const list = dialog.querySelector('[role="radiogroup"]');
  const count = dialog.querySelector("[data-placecount]");
  const go = dialog.querySelector("[data-placego]");
  const cancel = dialog.querySelector("[data-placecancel]");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", title);
  if (chooser.kind === "library-footage") dialog.setAttribute("data-library-footage-place", "");
  count.setAttribute("role", "status");
  search.disabled = false;
  search.setAttribute("type", "search");
  search.setAttribute("placeholder", "Filter destinations");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", "Where in the script");
  go.setAttribute("type", "button");
  cancel.setAttribute("type", "button");
  scrim.append(dialog);
  let selectedKey = chooser.choices[0]?.key ?? null;
  let query = "", includeChildren = true;
  let none = null, busy = false;
  const updateConfirm = () => {
    const intent = placementIntent(chooser, query, selectedKey, includeChildren);
    go.setAttribute("aria-disabled", String(busy || !intent));
    go.disabled = busy || !intent;
    const label = chooser.choices.find(choice => choice.key === selectedKey)?.previewLabel ??
      (includeChildren ? chooser.withChildren : chooser.withoutChildren).label;
    count.querySelector("span").textContent = label;
  };
  function renderChoices() {
    const filtered = filterChoices(chooser.choices, query, selectedKey);
    selectedKey = filtered.selectedKey;
    list.replaceChildren();
    none?.remove();
    none = null;
    if (!filtered.visible.length) {
      none = html(document, "span", "No destinations match.");
      none.setAttribute("data-placenone", "1");
      list.before(none);
    }
    let section = Symbol("none");
    for (const choice of filtered.visible) {
      if (section !== choice.sectionId) {
        section = choice.sectionId;
        list.append(headingTemplate.instantiate(document, viewport,
          templateValues(headingTemplate, viewport, slot => slot.kind === "text" ? choice.section : undefined)));
      }
      const gap = gapTemplate.instantiate(document, viewport, templateValues(gapTemplate, viewport, slot => {
        if (slot.kind === "data-gap") return choice.key;
        if (slot.kind === "text") return choice.label;
        if (slot.kind === "name") return "stgap";
        return undefined;
      }));
      const radio = gap.querySelector("input");
      radio.disabled = false;
      radio.type = "radio";
      radio.name = "stgap";
      radio.checked = choice.key === selectedKey;
      radio.addEventListener("change", () => {
        if (radio.checked && !busy) { selectedKey = choice.key; updateConfirm(); }
      });
      list.append(gap);
    }
    updateConfirm();
  }
  search.addEventListener("input", () => { query = search.value; renderChoices(); });
  if (chooser.includeEnabled) include.addEventListener("change", () => {
    includeChildren = include.checked; updateConfirm();
  });
  renderChoices();
  return {
    scrim, dialog, go, cancel,
    focus() { (list.querySelector("input:checked") ?? search).focus(); },
    intent: () => busy ? null : placementIntent(chooser, query, selectedKey, includeChildren),
    setBusy(value) {
      busy = value;
      for (const node of dialog.querySelectorAll("input, button")) node.disabled = value;
      dialog.setAttribute("aria-busy", String(value));
      updateConfirm();
    },
  };
}

// Keep the pending guard across a successful writer remount. The edit writer
// also guards uncertain outcomes and stale captured snapshots independently.
let pending = false;
// Only logical identity may survive a redraw, scoped to the current edit owner.
const carriedMenus = new WeakMap();
// A completed native click may release a typing-blur redraw before opening.
// Only the current mount can admit that exact intent; never carry a press.
const previewMounts = new WeakMap();
const editMounts = new WeakMap();
const noteEditorMounts = new WeakMap();
export function rehomeStashNoteEditor(edits, root) { noteEditorMounts.get(edits)?.(root); }
// Opening a clip leaves a new Stash note or section name, whose save then redraws the panel once.
const carriedPreviews = new WeakMap();
// The same for a saved note or row opened for editing, and any redraw keeps the words typed in a note.
const carriedEditors = new WeakMap();
const savingEditor = "[data-z44-new-note], [data-z44-section-editor]";
const fresh = press => press && performance.now() - press.at < 1000;
export function mountStashPlacement({ host, frame, edits, viewport, onResize }) {
  const document = host.ownerDocument;
  let open = null, modal = null, auxiliary = null, disposed = false, pressed = null, consumed = null;
  const project = edits.state()?.document?.id;
  const projectId = edits.state()?.document?.projectId;
  let release = null, clickTimer = null, restorePress = null;
  const clearPress = () => {
    globalThis.clearTimeout(clickTimer);
    clickTimer = null;
    pressed = consumed = restorePress = null;
    const done = release;
    release = null;
    void done?.();
  };
  const liveTrigger = target => {
    const trigger = target.closest?.(selector);
    return trigger && host.contains(trigger) ? trigger : null;
  };
  const closeMenu = (focus = false) => {
    if (!open) return;
    const { menu, trigger, row } = open;
    open = null;
    menu.remove();
    row.removeAttribute("data-z57-menu-open");
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  };
  const showMenu = trigger => {
    if (!edits.writable || pending || modal || auxiliary) return;
    const id = trigger.getAttribute("data-more");
    const items = stashMenuItems(edits.state()?.document, id);
    if (!items.length) return;
    const row = trigger.closest("[data-sitem]");
    const menu = renderStashMenu(document, viewport(), trigger, items);
    row.after(menu);
    row.setAttribute("data-z57-menu-open", "");
    trigger.setAttribute("aria-expanded", "true");
    open = { menu, trigger, row, id, items };
    menu.querySelector("[data-sact]")?.focus();
  };
  function closeModal(focus = true) {
    if (!modal) return;
    const { ui, id, background } = modal;
    modal = null;
    ui.scrim.remove();
    for (const [node, wasInert] of background) node.inert = wasInert;
    if (focus) findTrigger(host, id)?.focus();
  }
  function showModal(id, copy) {
    const chooser = createPlacementChooser(edits.state()?.document, id, copy);
    if (!chooser || !edits.writable || pending) { findTrigger(host, id)?.focus(); return; }
    const ui = renderPlacementDialog(document, viewport(), chooser);
    // Keep keyboard and pointer interaction inside this real modal, including
    // the page's global Undo and row-action controls.
    const background = [...frame.children].map(node => [node, node.inert]);
    for (const [node] of background) node.inert = true;
    frame.append(ui.scrim);
    modal = { id, chooser, ui, background };
    ui.cancel.addEventListener("click", () => { if (!pending) closeModal(); });
    ui.go.addEventListener("click", async () => {
      if (pending || !edits.writable || modal?.ui !== ui) return;
      const intent = ui.intent();
      if (!intent) return;
      pending = true;
      ui.setBusy(true);
      try {
        const label = (copy ? "Copy " : "Place ") + "“" + chooser.source + "”";
        const result = intent.kind === "stash_insert_intent"
          ? await edits.visual(intent.destination.rowId, intent, label,
            { selector: '[data-rowid=' + JSON.stringify(intent.destination.rowId) + '] [data-addvisual]' })
          : await edits.placement(intent, label, placementFocus(chooser));
        if (!result?.ok && !disposed) closeModal();
      } finally {
        pending = false;
        if (modal?.ui === ui) { ui.setBusy(false); closeModal(); }
      }
    });
    ui.focus();
  }
  // An open clip player gives way to the next clip chosen; dialogs and a trim being saved do not.
  const blocked = intent => auxiliary && (!auxiliary.replaceable?.() ||
    !!intent && auxiliary.preview?.clipId === intent.clipId && auxiliary.preview.ownerId === intent.ownerId);
  const closeAuxiliary = (focus = true) => {
    if (!auxiliary) return;
    const { destroy, id, preview, fromBody } = auxiliary;
    auxiliary = null;
    destroy();
    if (focus) (preview && findPreview(host, preview) || fromBody && findEditBody(host, id) || findTrigger(host, id))?.focus();
  };
  function showAuxiliary(basis, title, build) {
    const id = basis.entry.rowId;
    const dialog = html(document, "dialog");
    dialog.className = "z57-stash-dialog";
    dialog.setAttribute("aria-label", title);
    const heading = html(document, "h2", title);
    heading.className = "z57-dialog-heading";
    dialog.append(heading);
    frame.append(dialog);
    let cleanup;
    auxiliary = { id, destroy: () => { cleanup?.(); dialog.remove(); } };
    const close = () => { if (!pending) closeAuxiliary(); };
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    cleanup = build(dialog, close);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }
  function button(text, action) {
    const node = html(document, "button", text);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }
  function appendAuxiliaryFooter(dialog, close, go) {
    const footer = html(document, "div");
    footer.className = "z57-dialog-footer";
    go.className = "z57-dialog-primary";
    footer.append(button("Cancel", close), go);
    dialog.append(footer);
  }
  const focusFor = (id, fromBody = false) => ({ selector: (fromBody ? '[data-open=' : '[data-more=') + JSON.stringify(id) + ']' });
  async function mutate(basis, resolve, label, research = false, fromBody = false, beforeRedraw, receipt = false) {
    if (!edits.writable || disposed || pending) return receipt ? { ok: false, committed: false } : false;
    pending = true;
    try {
      const result = await edits.stashCommand(resolve, label, focusFor(basis.entry.rowId, fromBody), basis.model, research,
        label === "Delete saved Stash material" ? { selector: "#next-z11-row2 [data-undo]" } : focusFor(basis.entry.rowId, fromBody), beforeRedraw);
      return receipt ? (typeof result?.ok === "boolean" ? result : { ok: false }) : Boolean(result?.ok);
    } finally { pending = false; }
  }
  function actionsFor(basis, fromBody = false, beforeRedraw, receipt = false) {
    return createStashActions((resolve, label) => mutate(basis, resolve, label, false, fromBody, beforeRedraw, receipt), () => basis.model);
  }
  function showChoices(basis, title, choices, confirm, action) {
    showAuxiliary(basis, title, (dialog, close) => {
      const status = html(document, "p");
      status.setAttribute("role", "status");
      let selected = null;
      const go = button(confirm, async () => {
        if (selected === null || pending || !edits.writable) return;
        go.disabled = true;
        try {
          if (await action(selected.value)) close();
          else status.textContent = "The saved item was not changed. Review the script status.";
        } catch (error) { status.textContent = error.message || "The saved item was not changed."; }
        finally { go.disabled = false; }
      });
      go.disabled = true;
      const group = html(document, "fieldset");
      group.append(html(document, "legend", title));
      for (const choice of choices) {
        const label = html(document, "label");
        const input = html(document, "input");
        input.type = "radio";
        input.name = "stash-choice";
        input.addEventListener("change", () => { if (input.checked) { selected = choice; go.disabled = false; } });
        label.append(input, document.createTextNode(choice.label));
        group.append(label);
      }
      if (!choices.length) status.textContent = "No eligible saved items are available.";
      dialog.append(group, status);
      appendAuxiliaryFooter(dialog, close, go);
    });
  }
  function showFootageChooser(basis, actions, replace) {
    const title = replace ? "Replace footage" : "Add footage";
    const id = basis.entry.rowId;
    showAuxiliary(basis, title, (dialog, close) => {
      const source = html(document, "select");
      source.setAttribute("aria-label", "Footage source");
      const option = (value, label) => { const node = html(document, "option", label); node.value = value; return node; };
      source.append(option("", "Saved clips in Stash"));
      const list = html(document, "fieldset");
      const status = html(document, "p");
      status.setAttribute("role", "status");
      let selected = null, generation = 0, closed = false;
      const go = button(replace ? "Replace" : "Attach", async () => {
        if (!selected || pending || !edits.writable || closed) return;
        const choice = selected;
        go.disabled = source.disabled = true;
        try {
          const ok = choice.saved ? await actions.attachFootage(id, choice.id, replace, basis.model) :
            await mutate(basis, () => ({ researchProjectId: choice.projectId, clipId: choice.clipId, clipVersion: choice.clipVersion,
              placement: { kind: "stash", sectionId: basis.entry.sectionId, noteRowId: id, replace } }), title, true);
          if (ok) close();
          else if (!closed) status.textContent = "Footage was not changed. Review the script status.";
        } catch (error) { if (!closed) status.textContent = error.message || "Footage was not changed."; }
        finally { if (!closed) { go.disabled = !selected; source.disabled = false; } }
      });
      go.disabled = true;
      const render = (choices, empty) => {
        selected = null;
        go.disabled = true;
        list.replaceChildren(html(document, "legend", "Choose footage"));
        for (const choice of choices) {
          const label = html(document, "label");
          const input = html(document, "input");
          input.type = "radio";
          input.name = "stash-footage";
          input.addEventListener("change", () => {
            if (input.checked && !pending) { selected = choice; go.disabled = false; }
          });
          label.append(input, document.createTextNode(choice.label));
          list.append(label);
        }
        status.textContent = choices.length ? "" : empty;
      };
      const saved = basis.clips.map(clip => ({ saved: true, id: clip.rowId, label: clip.label }));
      async function load() {
        const started = ++generation;
        if (!source.value) {
          render(saved, "No eligible independent clips in Stash. Choose a Research project.");
          return;
        }
        render([], "Loading logged clips…");
        try {
          const cards = await edits.stashCatalog(source.value);
          if (closed || started !== generation) return;
          render(cards.map(card => ({ ...card, label: card.title + " · " + card.transcript })), "No logged clips in this project.");
        } catch { if (!closed && started === generation) render([], "Research footage is unavailable."); }
      }
      source.addEventListener("change", () => void load());
      dialog.append(source, list, status);
      appendAuxiliaryFooter(dialog, close, go);
      render(saved, "No eligible independent clips in Stash.");
      if (edits.stashCatalog) void Promise.resolve(edits.stashCatalog()).then(projects => {
        if (closed || disposed) return;
        for (const project of projects) source.append(option(project.id, project.title));
        if (!saved.length && projects.length && !source.value) {
          source.value = projects[0].id;
          void load();
        }
      }).catch(() => { if (!closed && !source.value && !saved.length) status.textContent = "No saved clips and Research footage is unavailable."; });
      return () => { closed = true; generation++; };
    });
  }
  // Notes use the existing text-only command; rows and groups use the staged editor below.
  function editNote(basis, opener, carried = null) {
    const id = basis.entry.rowId;
    const original = basis.entry.row.text ?? "";
    const form = html(document, "form");
    form.setAttribute("data-z44-edit-note", id);
    const input = html(document, "textarea");
    input.setAttribute("data-noteedit", "");
    input.setAttribute("aria-label", "Edit note");
    input.rows = 3;
    input.value = carried?.draft ?? original;
    const status = html(document, "p");
    status.setAttribute("role", "status");
    let finished = false, saving = false;
    const retainDraft = () => { if (!finished && input.value !== original) edits.retain?.(input.value); };
    const cancel = button("Cancel", () => {
      if (pending) return;
      finished = true;
      closeAuxiliary();
    });
    const save = html(document, "button", "Save note");
    save.type = "submit";
    form.append(input, save, cancel, status);
    opener.after(form);
    opener.hidden = true;
    const state = auxiliary = { id, fromBody: true, carryEditor() {
      if (saving || finished) return null;
      const editor = { note: true, original, draft: input.value, selection: [input.selectionStart, input.selectionEnd],
        focused: form.contains(document.activeElement) };
      finished = true;
      return editor;
    }, destroy() {
      if (!saving) retainDraft();
      form.remove();
      opener.hidden = false;
    }, rehome(root) {
      const next = edits.writable && findEditBody(root, id);
      if (!next) { closeAuxiliary(false); return; }
      if (next === opener) return;
      const focused = form.contains(document.activeElement) ? document.activeElement : null;
      next.after(form);
      next.hidden = true;
      opener.hidden = false;
      opener = next;
      focused?.focus({ preventScroll: true });
    } };
    const actions = actionsFor(basis, true, () => { finished = true; });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (pending || disposed || auxiliary !== state || !edits.writable) return;
      if (input.value === original) { finished = true; closeAuxiliary(); return; }
      saving = true;
      input.disabled = save.disabled = cancel.disabled = true;
      try {
        if (await actions.editNote(id, input.value)) {
          finished = true;
          if (auxiliary === state) closeAuxiliary();
        } else status.textContent = "The note was not saved. Review the script status.";
      } catch (error) { status.textContent = error.message || "The note was not saved."; }
      finally {
        saving = false;
        if (auxiliary !== state) retainDraft();
        input.disabled = save.disabled = cancel.disabled = false;
      }
    });
    form.addEventListener("keydown", event => {
      if (event.isComposing || event.key !== "Escape" || pending) return;
      event.preventDefault();
      event.stopPropagation();
      finished = true;
      closeAuxiliary();
    });
    if (carried) input.setSelectionRange?.(...carried.selection);
    if (!carried || carried.focused) input.focus({ preventScroll: !!carried });
  }
  // The classic row editor's modules load on first use: no other visitor needs them.
  async function editSaved(basis, fromBody = false) {
    const id = basis.entry.rowId;
    const identity = edits.sessionIdentity;
    const carryEditor = host.querySelector(savingEditor) ? () => ({ fromBody }) : undefined;
    const waiting = auxiliary = { id, fromBody, carryEditor, destroy() {} };
    let mountStashRowEditor;
    try { ({ mountStashRowEditor } = await import("../stash-row-editor.js")); }
    catch {
      if (auxiliary !== waiting) return;
      closeAuxiliary();
      document.defaultView.alert?.("The row editor could not be loaded. Check your connection and try again.");
      return;
    }
    if (auxiliary !== waiting || disposed) return;
    if (edits.sessionIdentity !== identity) { closeAuxiliary(); return; }
    const current = edits.state()?.document;
    if (!edits.writable || current?.id !== basis.model.id || current?.projectId !== basis.model.projectId ||
        documentStashSnapshot(current) !== basis.snapshot) {
      // The new note that was being written may have saved meanwhile; this row must still be the same.
      const now = carryEditor && current?.id === basis.model.id && edits.writable && stashActionBasis(current, id);
      if (!now || JSON.stringify([now.entry, now.members, now.groupId]) !== JSON.stringify([basis.entry, basis.members, basis.groupId])) {
        closeAuxiliary();
        return;
      }
      basis = now;
    }
    const styles = ["/rows-editor.css", "/narration-editor.css", "/stash-row-editor.css"].map(href => {
      const css = html(document, "link");
      css.rel = "stylesheet";
      css.href = href;
      document.head.append(css);
      return css;
    });
    const scope = { projectId: basis.model.projectId, documentId: basis.model.id };
    const editor = mountStashRowEditor({ host: frame, getDocument: () => edits.state()?.document,
      applyCommand: (...args) => edits.stageStash(...args), fetchProjection: model => edits.stashProjection(model),
      onSave: async (members, meta) => {
        // Only the detached row Save asks for the writer receipt. Other Stash
        // actions retain their existing Boolean contract. A bare false here
        // is saveMembers' own pre-queue validation refusal.
        const result = await actionsFor(basis, fromBody, undefined, true).saveMembers(members, meta);
        return result === false ? { ok: false, committed: false } : result;
      },
      onRefusedText: text => retainSavedRowText(edits, identity, scope.projectId, scope.documentId,
        () => !disposed && auxiliary === openedEditor, text) });
    const dialog = frame.querySelector("dialog.stash-row-editor");
    dialog?.setAttribute("data-next-stash-editor", "");
    const openedEditor = auxiliary = { id, fromBody, carryEditor, destroy: () => { editor.destroy(); styles.forEach(css => css.remove()); } };
    dialog?.addEventListener("close", () => { if (auxiliary?.id === id) closeAuxiliary(); });
    const opened = editor.open({ row: basis.entry.row, members: basis.members, groupId: basis.groupId,
      expectedRevision: current.rowEditRevision ?? 0, expectedRowIds: basis.members.map(row => row.id) });
    if (!opened) closeAuxiliary();
  }
  function openClip(basis, state, savedRow, opener, preview = null) {
    if (!savedRow || !opener || !host.contains(opener) || !edits.writable || disposed || pending || modal || blocked(preview)) return;
    const pin = savedRow.researchClip;
    const id = basis.entry.rowId;
    const anchor = opener.closest("[data-cmt-stash]");
    if (!pin || !anchor) return;
    closeAuxiliary(false);
    const plain = plainResearchCard(pin);
    if (plain) {
      const close = () => closeAuxiliary();
      const { panel, node, button, heading, header } = clipPlayerShell(document, plain.title, close);
      panel.setAttribute("data-z55-stash-player", "");
      heading.setAttribute("data-footage-preview-title", "");
      node("span", "z55-muted", "Stash · Saved clip");
      const stage = node("div", "z55-stage");
      const media = node("div", "z55-media", undefined, stage);
      const actions = node("div", "z55-actions");
      const play = button("Play source preview", actions, () => {
        if (!player.toggle()) void player.load("saved", null).catch(error => showStatus(plainPreviewUnavailable(error)));
      });
      play.hidden = !plain.hasLocalPreview;
      node("span", "z55-readout", plain.range, actions);
      const status = node("div", "z55-status", plain.hasLocalPreview ? "" : "Playback unavailable here.");
      status.setAttribute("role", "status");
      status.setAttribute("data-footage-player-status", "");
      const showStatus = message => { status.textContent = message; geometry.clamp(); };
      const player = mountVerifiedFootagePlayer(media, (_action, { signal }) => edits.stashSourcePreview(state, savedRow.id, signal),
        () => {}, showStatus, playing => { play.textContent = playing ? "Pause source preview" : "Play source preview"; });
      const resize = button("⤡", panel, null, "Resize the clip player; arrow keys adjust width");
      resize.className = "z55-resize";
      panel.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      });
      frame.append(panel);
      const geometry = positionClipPlayer({ frame, panel, header, resize, viewport, anchor, opener, alive: () => panel.isConnected });
      auxiliary = { id, preview, resize: geometry.resize, destroy: () => { player.clear(); panel.remove(); },
        replaceable: () => true, carry: !!preview && !!host.querySelector(savingEditor) };
      panel.focus();
      return;
    }
    const bundle = basis.model.stash?.find(bundle => bundle.rows.some(row => row.id === id));
    const { settled, revision, digest: expectedDigest } = state;
    const binding = savedRow.frameBinding, range = savedRow.visualOnlyTiming?.selectedSourceRange;
    const bindOnSave = !binding && !range && savedRow.payload?.pictureKind === "unresolved_visual" &&
      savedRow.payload.source?.kind === "unresolved_visual";
    const canTrim = basis.entry.kind === "clip" && savedRow.id === id && preview?.kind !== "attachment" && settled && bundle && !basis.groupId && expectedDigest && pin.loggedSelection &&
      !savedRow.payload?.youtubePresentation && (bindOnSave || binding && range && savedRow.payload?.pictureKind === "clip");
    const row = opener.closest("[data-sitem]");
    const picture = [...(row?.querySelectorAll("[data-z44-picture-row]") ?? [])]
      .find(node => node.getAttribute("data-z44-picture-row") === savedRow.id &&
        node.closest("[data-sitem]") === row);
    const player = mountStashClipPlayer({ frame, viewport, anchor, opener,
      title: pin.video?.title || "Saved clip", picture: picture?.style.backgroundImage,
      loadClip: async () => {
        const clip = await edits.stashClip(pin);
        return clip && playedClip(clip, savedRow);
      },
      ...(canTrim ? { prepareTrim: async () => {
        const verified = bindOnSave ? await edits.stashTrimBinding(state, savedRow) : binding;
        if (!verified) return null;
        return {
          binding: verified, range: range ?? { startFrame: verified.loggedStartFrame,
            durationFrames: verified.loggedEndFrame - verified.loggedStartFrame }, logged: pin.loggedSelection,
          save: frames => {
            auxiliary.carry = false; // This save's own redraw closes the player.
            return edits.placement({ kind: "trim_stash_clip", bundleId: bundle.id, rowId: id,
              rowVersion: savedRow.version, researchProjectId: pin.researchProjectId, clipId: pin.clipId,
              clipVersion: pin.clipVersion, expectedRevision: revision, expectedDigest, ...frames,
              ...(bindOnSave && { binding: verified }) }, "Trim saved clip", {
              undoFocus: focusFor(id), redoFocus: focusFor(id),
            });
          },
        };
      } } : {}),
      onClose: () => closeAuxiliary() });
    auxiliary = { id, preview, destroy: player.destroy, resize: player.resize,
      replaceable: () => !player.saving(), carry: !!preview && !!host.querySelector(savingEditor) };
  }
  function dispatch(id, action) {
    if (["place", "copy"].includes(action.key)) { showModal(id, action.key === "copy"); return; }
    const state = edits.state();
    const basis = stashActionBasis(state?.document, id);
    if (!basis || !stashMenuItems(basis.model, id).some(item => item.key === action.key && item.wired)) return;
    const actions = actionsFor(basis);
    switch (action.key) {
      case "edit": void editSaved(basis); break;
      case "open": openClip(basis, state, stashPreviewRow(basis.model, id, "clip"), findTrigger(host, id)); break;
      case "move":
        showChoices(basis, "Move to section", basis.sections.map(section => ({ label: section.title, value: section.id })),
          "Move", sectionId => actions.moveOutline(id, stashSectionDestination(basis, sectionId), basis.model));
        break;
      case "footage":
      case "replace":
        showFootageChooser(basis, actions, action.key === "replace");
        break;
      case "detach":
      case "delete":
        showAuxiliary(basis, action.label, (dialog, close) => {
          const status = html(document, "p", action.key === "delete" ?
            "Delete this saved item and the items below it? Undo remains available." :
            "Return the attached footage to Stash?");
          status.setAttribute("role", "status");
          const go = button(action.label, async () => {
            if (pending || !edits.writable) return;
            go.disabled = true;
            try {
              const ok = await (action.key === "delete" ? actions.deleteSaved(id, basis.model) :
                actions.detachFootage(id, undefined, basis.model));
              if (ok) close();
              else status.textContent = "The saved item was not changed.";
            } catch (error) { status.textContent = error.message || "The saved item was not changed."; }
            finally { go.disabled = false; }
          });
          dialog.append(status);
          appendAuxiliaryFooter(dialog, close, go);
        });
        break;
    }
  }
  const admitPreview = (intent, originProject, originDocument, requireFocus = false) => {
    if (disposed || !edits.writable || pending || modal || blocked(intent) ||
        projectId !== originProject || project !== originDocument) return;
    const opener = findPreview(host, intent);
    if (!opener || requireFocus && document.activeElement !== opener) return;
    const state = edits.state();
    if (state?.document?.projectId !== projectId || state?.document?.id !== project) return;
    const basis = stashActionBasis(state.document, intent.ownerId);
    const savedRow = basis && stashPreviewRow(basis.model, intent.ownerId, intent.kind, intent.clipId, intent.identity);
    if (!savedRow) return;
    closeMenu();
    openClip(basis, state, savedRow, opener, intent);
  };
  previewMounts.set(edits, admitPreview);
  const admitEdit = (id, basis, requireFocus = false) => {
    if (disposed || !edits.writable || pending || modal || auxiliary) return;
    const opener = findEditBody(host, id);
    if (!opener || requireFocus && document.activeElement !== opener) return;
    const current = edits.state()?.document;
    if (current?.id !== basis.model.id || current?.projectId !== basis.model.projectId ||
        documentStashSnapshot(current) !== basis.snapshot) return;
    const fresh = stashActionBasis(current, id);
    if (!fresh) return;
    closeMenu();
    if (fresh.entry.kind === "note") editNote(fresh, opener);
    else if (fresh.entry.kind === "row") void editSaved(fresh, true);
  };
  editMounts.set(edits, admitEdit);
  const rehomeNote = root => auxiliary?.rehome?.(root);
  noteEditorMounts.set(edits, rehomeNote);
  const click = event => {
    const body = event.target.closest?.(editBodySelector);
    if (body && host.contains(body)) {
      const id = editBodyId(body);
      const basis = id && stashActionBasis(edits.state()?.document, id);
      if (!basis || disposed || !edits.writable || pending || modal || auxiliary ||
          restorePress?.edit && (restorePress.trigger !== body || restorePress.edit.snapshot !== basis.snapshot)) {
        clearPress(); return;
      }
      const done = release;
      release = null;
      clearPress();
      if (done) {
        body.focus({ preventScroll: true });
        void Promise.resolve(done(focusFor(id, true))).then(() => {
          editMounts.get(edits)?.(id, basis, true);
        }).catch(() => {});
      } else admitEdit(id, basis);
      return;
    }
    const direct = event.target.closest?.(previewSelector);
    if (direct && host.contains(direct)) {
      const intent = previewIntent(direct);
      if (!intent || disposed || !edits.writable || pending || modal || blocked(intent)) { clearPress(); return; }
      if (restorePress?.preview && (restorePress.trigger !== direct ||
          restorePress.preview.identity !== intent.identity || restorePress.preview.ownerId !== intent.ownerId ||
          restorePress.preview.marker !== intent.marker || restorePress.preview.clipId !== intent.clipId)) {
        clearPress(); return;
      }
      const done = release;
      release = null;
      clearPress();
      // Finish any pending typing-blur redraw before mounting the player,
      // rather than opening an auxiliary that the redraw immediately destroys.
      // Focus the real opener so an intervening navigation/focus change refuses
      // the completed gesture. No hold survives through playback.
      if (done) {
        direct.focus({ preventScroll: true });
        const focus = { selector: "[" + intent.marker + "=" + JSON.stringify(intent.ownerId) + "]" };
        void Promise.resolve(done(focus)).then(() => {
          previewMounts.get(edits)?.(intent, projectId, project, true);
        }).catch(() => {});
      } else admitPreview(intent, projectId, project);
      return;
    }
    const trigger = liveTrigger(event.target);
    if (trigger) {
      const trailing = fresh(consumed) && consumed.id === trigger.getAttribute("data-more") &&
        event.detail > 0 && (event.pointerId == null || event.pointerId === consumed.pointerId);
      if (!(trailing && open?.trigger === trigger)) {
        const same = open?.trigger === trigger;
        closeMenu(same);
        if (!same) showMenu(trigger);
      }
      // Release only after the menu is open, so the blur refresh carries an
      // actual menu rather than replacing the trigger mid-gesture.
      clearPress();
      return;
    }
    clearPress();
    const button = event.target.closest?.("[data-sact]");
    if (!open || !button || !open.menu.contains(button)) return;
    const action = open.items.find(item => item.key === button.getAttribute("data-sact"));
    if (!action?.wired || pending || !edits.writable) return;
    const { id } = open;
    closeMenu(false);
    dispatch(id, action);
  };
  const pointerdown = event => {
    clearPress();
    const previewButton = event.target.closest?.(previewSelector);
    const editBody = event.target.closest?.(editBodySelector);
    const direct = previewButton || editBody || event.target.closest?.(directRestoreSelector);
    const edit = editBody && stashActionBasis(edits.state()?.document, editBodyId(editBody));
    const preview = previewButton && previewIntent(previewButton);
    if (direct && host.contains(direct) && (!previewButton || preview && !blocked(preview)) && (!editBody || edit && !auxiliary) &&
        event.button === 0 && event.isPrimary !== false && edits.writable && !pending && !modal) {
      release = edits.holdBlurRefresh?.();
      restorePress = { trigger: direct, pointerId: event.pointerId, preview, edit };
    }
    const trigger = liveTrigger(event.target);
    if (trigger && event.button === 0 && event.isPrimary !== false && edits.writable && !pending && !modal) {
      // Typing blur can redraw the entire Stash between pointerdown and click.
      // Use the writer's existing gesture hold instead of depending on the
      // renderer finishing that redraw before the physical click arrives.
      release = edits.holdBlurRefresh?.();
      pressed = { id: trigger.getAttribute("data-more"), at: performance.now(), pointerId: event.pointerId };
    }
    if (open && !open.menu.contains(event.target) && !open.trigger.contains(event.target)) closeMenu();
  };
  const cancelPress = event => {
    if (restorePress) {
      if (event.pointerId != null && event.pointerId !== restorePress.pointerId) return;
      if (event.type === "pointerup" && restorePress.trigger.contains(event.target)) clickTimer = globalThis.setTimeout(clearPress, 0);
      else clearPress();
      return;
    }
    const press = pressed ?? consumed;
    if (!press || (event.pointerId != null && event.pointerId !== press.pointerId)) return;
    if (event.type === "pointerup" && liveTrigger(event.target)?.getAttribute("data-more") === press.id) {
      // A native click normally follows pointerup. Do not hold the writer
      // indefinitely if the browser suppresses that click.
      clickTimer = globalThis.setTimeout(clearPress, 0);
      return;
    }
    if (consumed && open?.id === consumed.id) closeMenu();
    clearPress();
  };
  const focusin = event => {
    if (open && event.target !== open.trigger && !open.menu.contains(event.target)) {
      closeMenu(); clearPress();
    } else if (pressed && !open && liveTrigger(event.target)?.getAttribute("data-more") !== pressed.id) {
      clearPress();
    }
    if (modal && !modal.ui.dialog.contains(event.target)) modal.ui.focus();
  };
  const keydown = event => {
    clearPress();
    if (auxiliary) {
      if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase()))
        event.stopImmediatePropagation();
      return;
    }
    if (modal) {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!pending) closeModal();
      } else if (event.key === "Tab") {
        const nodes = [...modal.ui.dialog.querySelectorAll("input, button")].filter(node => !node.disabled);
        if (!nodes.length) { event.preventDefault(); return; }
        const at = nodes.indexOf(document.activeElement);
        if (at < 0 || (event.shiftKey ? at === 0 : at === nodes.length - 1)) {
          event.preventDefault();
          nodes[event.shiftKey ? nodes.length - 1 : 0].focus();
        }
      } else if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
        // Native search editing stays available, but not the global script Undo.
        event.stopImmediatePropagation();
      }
      return;
    }
    if (!open || !(open.menu.contains(event.target) || event.target === open.trigger)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(true); return; }
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    const entries = [...open.menu.querySelectorAll("[data-sact]")];
    const at = entries.indexOf(document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    event.preventDefault();
    entries[at < 0 ? (step === 1 ? 0 : entries.length - 1) : (at + step + entries.length) % entries.length].focus();
  };
  const windowBlur = () => { clearPress(); closeMenu(); };
  host.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("pointerup", cancelPress, true);
  document.addEventListener("pointercancel", cancelPress, true);
  document.addEventListener("focusin", focusin, true);
  document.defaultView.addEventListener("keydown", keydown, true);
  document.defaultView.addEventListener("blur", windowBlur);
  onResize(() => {
    clearPress();
    closeMenu();
    auxiliary?.resize?.();
    if (!pending) { closeModal(); return; }
    if (!modal) return;
    // A compact resize can replace frame children while the save is in flight.
    for (const node of frame.children) {
      if (node === modal.ui.scrim || modal.background.some(([prior]) => prior === node)) continue;
      modal.background.push([node, node.inert]);
      node.inert = true;
    }
  });
  const carried = carriedMenus.get(edits);
  carriedMenus.delete(edits);
  if (carried && carried.project === project && edits.writable && !pending) {
    const trigger = findTrigger(host, carried.id);
    if (trigger && (!carried.press || fresh(carried.press))) {
      showMenu(trigger);
      if (open && carried.press) consumed = carried.press;
    }
  }
  const carriedPreview = carriedPreviews.get(edits);
  carriedPreviews.delete(edits);
  if (carriedPreview?.project === project) admitPreview(carriedPreview.preview, projectId, project);
  const carriedEditor = carriedEditors.get(edits);
  carriedEditors.delete(edits);
  if (carriedEditor) {
    const opener = findEditBody(host, carriedEditor.id);
    const basis = carriedEditor.project === project && edits.writable && !auxiliary &&
      stashActionBasis(edits.state()?.document, carriedEditor.id);
    if (carriedEditor.note) {
      if (basis && opener && basis.entry.kind === "note" && (basis.entry.row.text ?? "") === carriedEditor.original) {
        editNote(basis, opener, carriedEditor);
      } else if (carriedEditor.draft !== carriedEditor.original) edits.retain?.(carriedEditor.draft);
    } else if (basis?.entry.kind === "row") void editSaved(basis, carriedEditor.fromBody);
  }
  return () => {
    disposed = true;
    if (previewMounts.get(edits) === admitPreview) previewMounts.delete(edits);
    if (editMounts.get(edits) === admitEdit) editMounts.delete(edits);
    if (noteEditorMounts.get(edits) === rehomeNote) noteEditorMounts.delete(edits);
    const editor = edits.redrawing && edits.writable && auxiliary?.carryEditor?.();
    if (editor) carriedEditors.set(edits, { ...editor, id: auxiliary.id, project });
    if (auxiliary?.carry) carriedPreviews.set(edits, { preview: auxiliary.preview, project });
    if (edits.writable && !pending && !modal && !auxiliary) {
      const press = fresh(consumed) ? consumed : !open && fresh(pressed) ? pressed : null;
      if (open || press) carriedMenus.set(edits, { id: open?.id ?? press.id, press, project });
    }
    clearPress();
    closeMenu();
    closeModal(false);
    closeAuxiliary(false);
    host.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("pointerup", cancelPress, true);
    document.removeEventListener("pointercancel", cancelPress, true);
    document.removeEventListener("focusin", focusin, true);
    document.defaultView.removeEventListener("keydown", keydown, true);
    document.defaultView.removeEventListener("blur", windowBlur);
  };
}

// Separate controller for the approved Extras menu; the ordinary Stash menu
// must never dispatch these actions (particularly during a Sorting lease).
export async function duplicateExtra(edits, source, basis) {
  if (!edits?.writable || !sameExtraSource(edits.state()?.document, source)) return { ok: false };
  return edits.placement({ kind: "duplicate_within_stash", projectId: source.projectId,
    documentId: source.documentId, rowIds: source.ids, stashSnapshot: documentStashSnapshot(basis) },
    "Duplicate saved item", { undoFocus: { selector: '[data-more=' + JSON.stringify(source.id) + ']' } });
}

export async function deleteExtra(edits, source, basis) {
  if (!edits?.writable || !sameExtraSource(edits.state()?.document, source)) return false;
  const actions = createStashActions((resolve, label) => edits.stashCommand(resolve, label,
    { selector: '[data-more=' + JSON.stringify(source.id) + ']' }, basis).then(result => result?.ok),
    () => basis);
  return actions.deleteSaved(source.id, basis);
}
