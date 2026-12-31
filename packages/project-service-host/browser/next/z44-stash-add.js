// #2267: the approved Stash add split button, inline note and logged clip picker.
// Drafts and chooser state are transient; only the acknowledged writer changes Stash.
import { createStashNoteCommand, documentStashSnapshot } from "../stash-actions.js";
import { stashSection, stashSectionCommand } from "./z44-stash-sections.js";
import { projectZ44 } from "./z44-stash-model.js";
import { focusNow } from "./z20-section-controls.js";
import { claimOverlay, overlayOpen, releaseOverlay } from "./z64-overlays.js";

const addSelector = "[data-addnote], [data-addnotemenu], [data-addsec], [data-secmorest], [data-secnote], [data-secclip]";
const menuKind = kind => ["menu", "section-menu", "section-confirm"].includes(kind);
const attribute = (marker, value) => "[" + marker + "=" + JSON.stringify(value) + "]";
const addTriggerSelector = trigger => {
  for (const marker of ["data-secnote", "data-secclip", "data-secmorest"])
    if (trigger.hasAttribute(marker)) return attribute(marker, trigger.getAttribute(marker));
  for (const marker of ["data-addnotemenu", "data-addsec", "data-addnote"])
    if (trigger.hasAttribute(marker)) return "[" + marker + "]";
  return null;
};
const sameStash = (model, basis) => model?.id === basis?.id && model?.projectId === basis?.projectId &&
  documentStashSnapshot(model) === documentStashSnapshot(basis);

export function newStashNote(model, text, sectionId, afterRowId = null, makeId) {
  const command = createStashNoteCommand(model, text, { sectionId, parentRowId: null, afterRowId }, makeId);
  return sectionId === null && afterRowId === null ? { ...command, atStart: true } : command;
}

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);

export function stashClipRequest(model, sectionId, card) {
  if (!projectZ44(model)?.sections.some(section => section.id === sectionId) ||
      !uuid(card?.projectId) || !uuid(card.clipId) || !Number.isSafeInteger(card.clipVersion) || card.clipVersion < 1)
    throw Error("Choose a current logged clip and Stash section.");
  return { researchProjectId: card.projectId, clipId: card.clipId, clipVersion: card.clipVersion,
    placement: { kind: "stash", sectionId, noteRowId: null, replace: false } };
}

/** The saved sibling the next note follows, if it is still where it was. */
const siblingOf = (model, sectionId, rowId) => model?.stashOutline?.some(entry =>
  entry.rowId === rowId && entry.parentRowId === null && entry.sectionId === sectionId) ? rowId : null;

// A note being written outlives a redraw that an earlier edit asked for.
const carried = new WeakMap();

export function mountStashAdd({ host, edits, onResize }) {
  const document = host.ownerDocument;
  let active = null, disposed = false, release = null, pressTimer = null;
  // The native click follows pointerup, so nothing under the pointer may move before it.
  let pressed = null;
  // A saved note is shown in place; the panel itself is redrawn once the writer leaves the box.
  let stale = false;
  const root = () => host.querySelector("[data-cmt-stash]");
  const model = () => edits.state()?.document;
  const writable = () => !disposed && edits.writable;
  const current = state => writable() && active === state && sameStash(model(), state.basis);
  const node = (tag, text, attrs = {}) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  };
  const button = (text, attrs, fn) => {
    const el = node("button", text, { type: "button", ...attrs });
    el.addEventListener("click", fn);
    return el;
  };
  const focusHere = () => {
    const focus = focusNow(document);
    return focus && { ...focus, ifActive: document.activeElement };
  };
  const releaseHold = focus => {
    document.defaultView.clearTimeout(pressTimer);
    pressTimer = null;
    const done = release;
    release = null;
    void done?.(focus);
    if (stale) void edits.leave?.(focus);
  };
  const hold = () => {
    document.defaultView.clearTimeout(pressTimer);
    release ??= edits.holdBlurRefresh?.();
  };
  function close(focus = false, keepHold = false, discardTitle = false) {
    const state = active;
    // Opening something else never discards words still in the box.
    if (state?.kind === "note" && (state.queue.length || state.input.value.trim())) return;
    releaseOverlay(document, close);
    active = null;
    if (state?.kind === "section-title" && !discardTitle && !state.submitted && state.input.value.trim() && state.input.value !== state.original) edits.retain(state.input.value);
    if (state) {
      state.ui.remove();
      state.heading?.removeAttribute("data-z44-section-naming");
      if (state.trigger.hasAttribute("data-addnotemenu") || state.trigger.hasAttribute("data-secmorest")) state.trigger.setAttribute("aria-expanded", "false");
      if (focus) root()?.querySelector(state.selector)?.focus();
    }
    if (!keepHold) releaseHold(stale ? focusHere() : undefined);
  }
  const start = (trigger, kind, sectionId, ui, basis = model()) => {
    const selector = addTriggerSelector(trigger);
    if (!writable() || !projectZ44(basis)?.sections.some(section => section.id === sectionId)) return null;
    if (active?.kind === "note") supersede(active);
    else close(false, true);
    hold();
    claimOverlay(document, close);
    return active = { trigger, kind, sectionId, selector, ui, basis, busy: false };
  };
  const triggerOf = sectionId => root()?.querySelector(sectionId === null ? "[data-addnote]" : attribute("data-secnote", sectionId));
  function place(state) {
    const tree = root()?.querySelector("[data-tree]");
    const block = tree?.querySelector(attribute("data-block", state.sectionId ?? "_top"));
    const after = state.afterRowId && block?.querySelector(attribute("data-sitem", state.afterRowId));
    if (after) after.after(state.ui);
    else if (state.sectionId === null) (block ?? tree)?.prepend(state.ui);
    else triggerOf(state.sectionId)?.parentElement.before(state.ui);
  }
  /** Move the box's words into the save queue, leaving the box empty for the next note. */
  function submit(state) {
    const text = state.input.value;
    if (!text.trim()) return;
    const line = node("div", text, { "data-z44-note-line": "" });
    state.input.before(line);
    state.input.value = "";
    state.queue.push({ text, line });
    void pump(state);
  }
  async function pump(state) {
    if (state.saving) return;
    state.saving = true;
    while (state.queue.length) if (!await saveNote(state, state.queue[0])) giveBack(state);
    state.saving = false;
    if (state.leaving) finish(state);
  }
  async function saveNote(state, item) {
    let saved = false, prior;
    const after = {};
    const beforeRedraw = async () => {
      saved = stale = true;
      state.queue.shift();
      state.afterRowId = item.rowId;
      if (active && active !== state && sameStash(prior, active.basis)) active.basis = model();
      const writing = () => state.queue.length || active && (active !== state || !state.leaving);
      if (writing()) return false;
      await state.press;
      await edits.settled();
      if (writing()) return false;
      // They are in the script now: its text is not redrawn until they leave it.
      if (document.activeElement?.closest?.("[data-prose]")) return false;
      return focusHere() ?? {};
    };
    try {
      await edits.stashCommand(document => {
        prior = document;
        const command = newStashNote(document, item.text, state.sectionId, siblingOf(document, state.sectionId, state.afterRowId));
        item.rowId = command.row.id;
        after.selector = attribute("data-open", item.rowId);
        return command;
      }, "Add Stash note", { selector: state.selector }, model(), false, after, beforeRedraw);
    } catch (error) {
      if (!saved) edits.refuseAction(error.message || "The note could not be saved.");
    }
    return saved;
  }
  /** Refused: the typed words go back in the box, before anything typed since. */
  function giveBack(state) {
    const text = [...state.queue.map(item => item.text), state.input.value].filter(value => value.trim()).join("\n");
    for (const { line } of state.queue) line.remove();
    state.queue = [];
    if (disposed || active && active !== state) { edits.retain(text); return; }
    active = state;
    state.leaving = false;
    state.input.value = text;
    state.input.hidden = false;
    if (!state.input.isConnected) state.ui.append(state.input);
    if (!state.ui.isConnected) place(state);
    hold();
    claimOverlay(document, close);
  }
  function finish(state) {
    if (active !== state) return;
    active = null;
    releaseOverlay(document, close);
    const focus = focusHere();
    if (stale) state.input.remove();
    else state.ui.remove();
    releaseHold(focus);
  }
  /** Save what is in the box, if anything, and close it without moving focus. */
  async function leave(state) {
    if (active !== state || state.leaving) return;
    state.leaving = true;
    state.press = pressed && new Promise(done => { pressed.done.push(done); });
    // Saving swaps the box for the whole note, which moves the controls below it. The click lands first.
    if (state.press) {
      await state.press;
      if (active !== state || !state.leaving) return;
    }
    submit(state);
    if (state.saving) state.input.hidden = true;
    else finish(state);
  }
  /** Another add control was chosen; this box's words still save. */
  function supersede(state) {
    submit(state);
    active = null;
    releaseOverlay(document, close);
    state.input.remove();
    if (!state.ui.childElementCount) state.ui.remove();
  }
  function showNote(trigger, sectionId, afterRowId = null, draft) {
    const ui = node("div", undefined, { "data-z44-new-note": "" });
    const input = node("textarea", undefined, { "data-noteedit": "", rows: "1", placeholder: "Write a note",
      "aria-label": "Note text. Enter saves and adds the next note, Escape cancels." });
    ui.append(input);
    const state = start(trigger, "note", sectionId, ui);
    if (!state) return false;
    Object.assign(state, { input, afterRowId, queue: [], saving: false, leaving: false, press: null, focused: false });
    place(state);
    if (!ui.isConnected) { close(true); return false; }
    input.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "Escape" || event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Enter" && input.value.trim()) { submit(state); return; }
        input.value = "";
        void leave(state);
        root()?.querySelector(state.selector)?.focus();
      }
    });
    input.addEventListener("focus", () => { state.focused = true; if (active === state) claimOverlay(document, close); });
    input.addEventListener("blur", () => {
      // Switching windows leaves the box focused.
      if (active !== state || state.leaving || document.activeElement === input) return;
      // An earlier edit's redraw restores its own focus last; only the writer's own press or key leaves.
      if (edits.redrawing && !pressed) {
        queueMicrotask(() => { if (active === state && input.isConnected) input.focus({ preventScroll: true }); });
        return;
      }
      state.focused = false;
      void leave(state);
    });
    if (draft) input.value = draft.text;
    if (!draft || draft.focused) input.focus();
    if (draft) input.setSelectionRange(draft.start, draft.end);
    return true;
  }
  /** Keep an unfinished note for the panel that replaces this one. A save already sent goes on by itself. */
  function carry(state) {
    const waiting = state.queue.splice(state.saving ? 1 : 0).map(item => item.text);
    const head = waiting.length ? waiting.join("\n") + "\n" : "";
    const text = head + state.input.value;
    if (!text.trim() && (!state.focused || state.leaving)) return;
    carried.set(edits, { documentId: state.basis.id, sectionId: state.sectionId, text, focused: state.focused,
      afterRowId: state.queue[0]?.rowId ?? state.afterRowId,
      start: head.length + state.input.selectionStart, end: head.length + state.input.selectionEnd });
    state.input.value = "";
  }
  function showMenu(trigger) {
    const menu = node("div", undefined, { "data-addmenu": "", role: "menu", "aria-label": "More ways to add" });
    const state = start(trigger, "menu", null, menu);
    if (!state) return;
    const clip = button("Add clip", { "data-addclip": "", role: "menuitem" }, () => {
      if (current(state)) showPicker(trigger, null);
      else close(true);
    });
    const still = button("Add still", { "data-addstill": "", role: "menuitem" }, () => {
      if (current(state)) showStillPicker(trigger);
      else close(true);
    });
    menu.append(clip, still);
    trigger.parentElement.append(menu);
    trigger.setAttribute("aria-expanded", "true");
    clip.focus();
  }
  function placeSectionEditor(state) {
    if (state.sectionId === null) root()?.querySelector("[data-tree]")?.append(state.ui);
    else {
      const header = root()?.querySelector(attribute("data-secmorest", state.sectionId))?.parentElement;
      if (!header) return;
      state.heading = header;
      header.before(state.ui);
      header.setAttribute("data-z44-section-naming", "");
    }
  }
  function showSectionEditor(trigger, sectionId, basis = model()) {
    const section = sectionId === null ? null : projectZ44(basis)?.sections.find(item => item.id === sectionId);
    if (sectionId !== null && !section) { edits.refuseAction("The Stash section is no longer available."); return; }
    const ui = node("div", undefined, { "data-z44-section-editor": section ? "rename" : "new" });
    const input = node("input", undefined, { type: "text", autocomplete: "off", maxlength: "300",
      ...(section ? { "data-secren": sectionId, "aria-label": "Section title. Enter saves, Escape cancels." } :
        { "data-secnew": "1", placeholder: "Section title", "aria-label": "New section title. Enter creates it, Escape cancels." }) });
    input.value = section?.title ?? "";
    ui.append(input);
    if (!section) ui.append(node("span", "Enter creates the section. Escape cancels."));
    const state = start(trigger, "section-title", sectionId, ui, basis);
    if (!state) return;
    Object.assign(state, { input, original: input.value, focused: false, submitted: false });
    placeSectionEditor(state);
    if (!ui.isConnected) { close(true); return; }
    input.addEventListener("keydown", event => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (state.busy) return;
      if (event.key === "Escape") close(true, false, true);
      else void saveTitle(state, true);
    });
    input.addEventListener("focus", () => { state.focused = true; });
    input.addEventListener("blur", () => {
      if (disposed || active !== state || state.busy || !input.isConnected || document.activeElement === input) return;
      if (edits.redrawing && !pressed) {
        queueMicrotask(() => { if (active === state && input.isConnected) input.focus({ preventScroll: true }); });
        return;
      }
      state.focused = false;
      void saveTitle(state, false);
    });
    input.focus();
    if (section) input.select();
  }
  // A click that blurred the title belongs to the next control, not the old
  // editor. Replay it once, against the current mounted Stash after the save.
  // A new focus, overlay, document, or lost write access cancels the replay.
  function finishTitle(state, discard = false, focus = false) {
    const followup = state.followup;
    const mayReplay = !active || active === state;
    if (active === state) close(focus, !!followup, discard);
    if (!followup) return;
    const latest = model();
    const trigger = document.querySelector("[data-cmt-stash]")?.querySelector(followup.selector);
    if (mayReplay && edits.writable && !overlayOpen(document) &&
        latest?.id === state.basis.id && latest?.projectId === state.basis.projectId &&
        trigger && !trigger.hasAttribute("data-z44-unwired") &&
        (document.activeElement === trigger || document.activeElement === followup.focus)) trigger.click();
    if (!disposed && !active) releaseHold(stale ? focusHere() : undefined);
  }
  async function saveTitle(state, stay) {
    if (active !== state || state.busy) return;
    if (!writable()) { close(false); return; }
    const intent = { kind: state.sectionId === null ? "create" : "rename", sectionId: state.sectionId, title: state.input.value };
    state.busy = true;
    state.blurSave = !stay;
    state.input.readOnly = true;
    // Let an outside click land before replacing its target on redraw, but send
    // the save before a panel change can dispose this editor.
    const press = !stay && pressed && new Promise(done => { pressed.done.push(done); });
    let command;
    try { command = stashSectionCommand(state.basis, intent); }
    catch (error) {
      edits.refuseAction(error.message);
      await press;
      state.busy = false; state.input.readOnly = false;
      if (!stay) finishTitle(state);
      return;
    }
    if (!command) {
      await press;
      finishTitle(state, true, stay);
      return;
    }
    state.submitted = true;
    const after = { selector: attribute("data-sechead", command.sectionId) };
    const beforeRedraw = async () => {
      await press;
      if (stay && document.activeElement === state.input) return after;
      if (document.activeElement?.closest?.("[data-prose]")) {
        stale = true;
        return false;
      }
      return focusHere() ?? {};
    };
    try {
      const result = await edits.stashCommand(() => command, state.sectionId === null ? "Add Stash section" : "Rename Stash section",
        { selector: state.selector }, state.basis, false, after, beforeRedraw);
      if (result?.ok || result?.committed) { finishTitle(state, true); return; }
    } catch (error) { edits.refuseAction(error.message || "The section could not be saved."); }
    await press;
    state.submitted = false;
    if (active === state) {
      state.busy = false; state.input.readOnly = false;
      if (stay) state.input.focus();
      else finishTitle(state);
    } else edits.retain(intent.title);
  }
  async function deleteSection(state, confirmed, basis = state.basis) {
    if (!writable() || active !== state || state.busy) return;
    state.busy = true;
    for (const control of state.ui.querySelectorAll("button")) control.disabled = true;
    try {
      const command = stashSectionCommand(basis, { kind: "delete", sectionId: state.sectionId, confirmed });
      const result = await edits.stashCommand(() => command, "Delete Stash section",
        { selector: state.selector }, basis, false, { selector: "#next-z11-row2 [data-undo]" });
      if (result?.ok || result?.committed) { if (active === state) close(); return; }
    } catch (error) { edits.refuseAction(error.message || "The section could not be deleted."); }
    if (active === state) close(true);
  }
  function showSectionMenu(trigger) {
    const sectionId = trigger.getAttribute("data-secmorest");
    const basis = model();
    if (!projectZ44(basis)?.sections.some(item => item.id === sectionId)) { edits.refuseAction("The Stash section is no longer available."); return; }
    const ui = node("div", undefined, { "data-secmenust": sectionId, role: "menu", "aria-label": trigger.getAttribute("aria-label") });
    const state = start(trigger, "section-menu", sectionId, ui, basis);
    if (!state) return;
    const rename = button("Rename", { "data-secact": "rename", role: "menuitem" }, () => {
      if (current(state)) showSectionEditor(trigger, sectionId, state.basis);
      else { edits.refuseAction("The saved Stash changed. Choose the section again."); close(true); }
    });
    const remove = button("Delete section", { "data-secact": "delete", role: "menuitem" }, () => {
      if (!current(state)) { edits.refuseAction("The saved Stash changed. Choose the section again."); close(true); return; }
      const confirmedBasis = state.basis;
      const currentSection = stashSection(confirmedBasis, sectionId);
      if (!currentSection.count) { void deleteSection(state, false, confirmedBasis); return; }
      state.kind = "section-confirm";
      ui.removeAttribute("data-secmenust");
      ui.setAttribute("data-z44-section-confirm", sectionId);
      ui.setAttribute("role", "dialog");
      ui.setAttribute("aria-label", "Delete section " + currentSection.title);
      const cancel = button("Cancel", {}, () => close(true));
      ui.replaceChildren(node("p", "Delete “" + currentSection.title + "”? Its " + currentSection.count +
        (currentSection.count === 1 ? " item will move" : " items will move") +
        " to the top of Stash. Nothing is deleted except the section heading. Undo restores it."),
        cancel, button("Delete section", { "data-z44-confirm-delete": "" }, () => void deleteSection(state, true, confirmedBasis)));
      cancel.focus();
    });
    ui.append(rename, remove);
    trigger.parentElement.after(ui);
    trigger.setAttribute("aria-expanded", "true");
    rename.focus();
  }
  // Stills also need an entry point without a script selection. Use the same
  // authenticated paged catalog as the visual picker, and capture to top-level Stash.
  function showStillPicker(trigger) {
    const ui = node("div", undefined, { "data-picker": "", role: "dialog", "aria-label": "Add a Research still to Stash" });
    const state = start(trigger, "still", null, ui);
    if (!state) return;
    const header = node("div", undefined, { "data-z44-picker-head": "" });
    header.append(node("strong", "Add a Research still to Stash"),
      button("✕", { "data-pickerx": "", "aria-label": "Cancel adding a still" }, () => { if (!state.busy) close(true); }));
    const source = node("select", undefined, { "aria-label": "Research project" });
    const status = node("span", "Loading Research stills…", { role: "status" });
    const list = node("div", undefined, { "data-z44-picker-list": "" });
    ui.append(header, source, status, list);
    root().append(ui);
    let generation = 0;
    async function choose(projectId, item) {
      if (state.busy) return;
      if (!current(state) || source.value !== projectId) {
        status.textContent = "The saved Stash or Research project changed. Choose the item again.";
        return;
      }
      state.busy = true;
      source.disabled = true;
      for (const choice of list.querySelectorAll("button")) choice.disabled = true;
      try {
        const result = await edits.captureResearch({ kind: "still", researchProjectId: projectId,
          itemId: item.itemId, itemVersion: item.itemVersion, credit: item.credit }, false,
          { current: () => active === state && writable() });
        if (active === state) {
          if (result?.ok || result?.committed) close();
          else status.textContent = result?.message || "Research still could not be saved. Choose again.";
        }
      } finally {
        if (active === state) {
          state.busy = false; source.disabled = false;
          for (const choice of list.querySelectorAll("button")) choice.disabled = false;
        }
      }
    }
    async function load(offset = 0) {
      const started = ++generation, projectId = source.value;
      if (!offset) list.replaceChildren();
      status.textContent = "Loading Research stills…";
      try {
        const page = await edits.stashStillCatalog(projectId, offset);
        if (active !== state || started !== generation || source.value !== projectId) return;
        status.textContent = page.stills.length || offset ? "" : "No saved Research stills.";
        for (const item of page.stills) {
          const choice = button("Add still " + item.title, { "data-z44-capture-still": item.itemId },
            () => void choose(projectId, item));
          if (item.credit) choice.append(node("small", item.credit));
          list.append(choice);
        }
        if (page.nextOffset !== null && page.nextOffset > offset) {
          const more = button("Load more stills", {}, () => { more.remove(); void load(page.nextOffset); });
          list.append(more);
        }
      } catch { if (active === state && started === generation) status.textContent = "Research stills are unavailable."; }
    }
    source.addEventListener("change", () => void load());
    void Promise.resolve().then(() => edits.stashCatalog()).then(projects => {
      if (active !== state) return;
      for (const project of projects) source.append(node("option", project.title, { value: project.id }));
      if (!projects.length) { status.textContent = "No authorized Research project."; source.hidden = true; }
      else { source.hidden = projects.length === 1; void load(); }
    }).catch(() => { if (active === state) status.textContent = "Research stills are unavailable."; });
    ui.querySelector("[data-pickerx]").focus();
  }
  function showPicker(trigger, sectionId) {
    const basis = model();
    const section = projectZ44(basis)?.sections.find(item => item.id === sectionId);
    if (!section) { close(true); return; }
    const title = sectionId === null ? "Add a clip to the top of Stash" : "Add a clip to “" + section.title + "”";
    const ui = node("div", undefined, { "data-picker": "", role: "dialog", "aria-label": title });
    const state = start(trigger, "clip", sectionId, ui, basis);
    if (!state) return;
    const header = node("div", undefined, { "data-z44-picker-head": "" });
    const heading = node("div");
    heading.append(node("strong", title), node("span", "Clips already logged in VERA Research for this project"));
    header.append(heading, button("✕", { "data-pickerx": "", "aria-label": "Cancel adding a clip" },
      () => { if (!state.busy) close(true); }));
    const source = node("select", undefined, { "aria-label": "Research project" });
    const status = node("span", "Loading logged clips…", { role: "status" });
    const list = node("div", undefined, { "data-z44-picker-list": "" });
    ui.append(header, source, status, list);
    root().append(ui);
    let generation = 0;
    const clock = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
    async function choose(card) {
      if (active !== state || state.busy) return;
      if (!current(state)) { edits.refuseAction("The saved Stash changed. Choose the clip again."); close(true); return; }
      state.busy = true;
      source.disabled = true;
      for (const choice of list.querySelectorAll("button")) choice.disabled = true;
      try {
        const request = stashClipRequest(state.basis, sectionId, card);
        const result = await edits.stashCommand(() => request, "Add Stash clip", { selector: state.selector },
          state.basis, true, { selector: "#next-z11-row2 [data-undo]" });
        if (active === state) close(!result?.ok);
      } catch (error) {
        if (active === state) {
          status.textContent = error.message || "The clip could not be saved.";
          state.busy = false; source.disabled = false;
          for (const choice of list.querySelectorAll("button")) choice.disabled = false;
        }
      }
    }
    async function load() {
      const started = ++generation;
      list.replaceChildren();
      status.textContent = "Loading logged clips…";
      try {
        const cards = await edits.stashCatalog(source.value);
        if (active !== state || started !== generation) return;
        status.textContent = cards.length ? "" : "No clips are logged in VERA Research for this project yet.";
        for (const card of cards) {
          const choice = button("", { "data-lib": card.clipId, "aria-label": "Add clip " + card.title }, () => void choose(card));
          const thumb = node("span", "No thumbnail", { "aria-hidden": "true", "data-z44-picker-thumb": "" });
          const words = node("span");
          words.append(node("strong", card.title), node("span", card.transcript));
          if (Number.isFinite(card.startMs) && Number.isFinite(card.endMs))
            words.append(node("small", "logged " + clock(card.startMs) + "–" + clock(card.endMs)));
          choice.append(thumb, words);
          list.append(choice);
        }
      } catch {
        if (active === state && started === generation) status.textContent = "Research footage is unavailable.";
      }
    }
    source.addEventListener("change", () => void load());
    void Promise.resolve().then(() => edits.stashCatalog()).then(projects => {
      if (active !== state) return;
      for (const project of projects) source.append(node("option", project.title, { value: project.id }));
      if (!projects.length) { status.textContent = "No clips are logged in VERA Research for this project yet."; source.hidden = true; }
      else { source.hidden = projects.length === 1; void load(); }
    }).catch(() => { if (active === state) status.textContent = "Research footage is unavailable."; });
    ui.querySelector("[data-pickerx]").focus();
  }
  const triggerFor = target => {
    const trigger = target.closest?.(addSelector);
    return trigger && root()?.contains(trigger) && !trigger.hasAttribute("data-z44-unwired") ? trigger : null;
  };
  const endPress = () => {
    const press = pressed;
    pressed = null;
    for (const done of press?.done ?? []) done();
  };
  function pointerup(event) {
    if (pressed?.id !== event.pointerId) return;
    if (event.type === "pointercancel") endPress();
    else document.defaultView.setTimeout(endPress, 0);
  }
  function pointerdown(event) {
    endPress();
    pressed = { id: event.pointerId, done: [] };
    if (triggerFor(event.target) && writable()) {
      hold();
      pressTimer = document.defaultView.setTimeout(() => { if (!active) releaseHold(); }, 1000);
    } else if (menuKind(active?.kind) && !active.busy && !active.ui.contains(event.target)) close();
  }
  function click(event) {
    const trigger = triggerFor(event.target);
    if (!trigger || !writable()) return;
    if (active?.busy) {
      if (active.kind === "section-title" && active.blurSave)
        active.followup = { selector: addTriggerSelector(trigger), focus: document.activeElement };
      return;
    }
    if (trigger === active?.trigger && menuKind(active.kind)) { close(true); return; }
    if (trigger.hasAttribute("data-addsec")) showSectionEditor(trigger, null);
    else if (trigger.hasAttribute("data-secmorest")) showSectionMenu(trigger);
    else if (trigger.hasAttribute("data-addnotemenu")) showMenu(trigger);
    else if (trigger.hasAttribute("data-secclip")) showPicker(trigger, trigger.getAttribute("data-secclip"));
    else showNote(trigger, trigger.hasAttribute("data-secnote") ? trigger.getAttribute("data-secnote") : null);
  }
  function keydown(event) {
    if (active?.kind === "section-menu" && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const items = [...active.ui.querySelectorAll("button")];
      const at = items.indexOf(document.activeElement);
      items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        (at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      return;
    }
    if (active && active.kind !== "note" && event.key === "Escape" && !active.busy) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  }
  function focusin(event) {
    if (menuKind(active?.kind) && !active.busy && event.target !== active.trigger && !active.ui.contains(event.target)) close();
  }
  host.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("pointerup", pointerup, true);
  document.addEventListener("pointercancel", pointerup, true);
  document.addEventListener("focusin", focusin);
  host.addEventListener("keydown", keydown);
  onResize?.(() => {
    if (active?.kind === "section-title") {
      const state = active, focused = state.focused;
      state.trigger = root()?.querySelector(state.selector) ?? state.trigger;
      placeSectionEditor(state);
      if (focused) state.input.focus({ preventScroll: true });
      return;
    }
    if (active?.kind !== "note") { close(); return; }
    // The panel was drawn again around the box.
    const { focused } = active;
    active.trigger = triggerOf(active.sectionId) ?? active.trigger;
    place(active);
    if (focused) active.input.focus({ preventScroll: true });
  });
  const kept = carried.get(edits);
  carried.delete(edits);
  if (kept && kept.documentId === model()?.id) {
    const trigger = triggerOf(kept.sectionId);
    if (!(trigger && showNote(trigger, kept.sectionId, kept.afterRowId, kept)) && kept.text.trim()) edits.retain(kept.text);
  }
  return () => {
    if (active?.kind === "note") carry(active);
    if (active?.kind === "section-title" && !active.submitted && active.input.value.trim() && active.input.value !== active.original) edits.retain(active.input.value);
    disposed = true;
    stale = false;
    const state = active;
    active = null;
    releaseOverlay(document, close);
    state?.ui.remove();
    releaseHold();
    endPress();
    host.removeEventListener("click", click);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("pointerup", pointerup, true);
    document.removeEventListener("pointercancel", pointerup, true);
    document.removeEventListener("focusin", focusin);
    host.removeEventListener("keydown", keydown);
  };
}
