// #2267: the approved Stash add split button, inline note and logged clip picker.
// Drafts and chooser state are transient; only the acknowledged writer changes Stash.
import { createStashNoteCommand, documentStashSnapshot } from "../stash-actions.js";
import { projectZ44 } from "./z44-stash-model.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

const addSelector = "[data-addnote], [data-addnotemenu], [data-secnote], [data-secclip]";
const attribute = (marker, value) => "[" + marker + "=" + JSON.stringify(value) + "]";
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

export function mountStashAdd({ host, edits, onResize }) {
  const document = host.ownerDocument;
  let active = null, disposed = false, release = null, pressTimer = null;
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
  const releaseHold = () => {
    document.defaultView.clearTimeout(pressTimer);
    pressTimer = null;
    const done = release;
    release = null;
    void done?.();
  };
  const hold = () => {
    document.defaultView.clearTimeout(pressTimer);
    release ??= edits.holdBlurRefresh?.();
  };
  function close(focus = false, keepHold = false) {
    releaseOverlay(document, close);
    const state = active;
    active = null;
    if (state) {
      state.ui.remove();
      if (state.trigger.hasAttribute("data-addnotemenu")) state.trigger.setAttribute("aria-expanded", "false");
      if (focus) root()?.querySelector(state.selector)?.focus();
    }
    if (!keepHold) releaseHold();
  }
  const start = (trigger, kind, sectionId, ui, basis = model()) => {
    const selector = trigger.hasAttribute("data-secnote") ? attribute("data-secnote", sectionId) :
      trigger.hasAttribute("data-secclip") ? attribute("data-secclip", sectionId) :
      trigger.hasAttribute("data-addnotemenu") ? "[data-addnotemenu]" : "[data-addnote]";
    if (!writable() || !projectZ44(basis)?.sections.some(section => section.id === sectionId)) return null;
    close(false, true);
    hold();
    claimOverlay(document, close);
    return active = { trigger, kind, sectionId, selector, ui, basis, busy: false };
  };
  async function saveNote(state, again) {
    if (active !== state || state.busy) return;
    const text = state.input.value;
    if (!text.trim()) { close(true); return; }
    if (!current(state)) {
      edits.refuseAction("The saved Stash changed. Add the note again.");
      close(true); return;
    }
    state.busy = true;
    let command;
    try {
      command = newStashNote(state.basis, text, state.sectionId, state.afterRowId);
      const focus = { selector: state.selector };
      const after = { selector: attribute("data-open", command.row.id) };
      const result = await edits.stashCommand(() => command, "Add Stash note", focus, state.basis, false, after);
      if (active === state) close(!result?.ok);
      // Enter saves and starts the next note after this exact newly saved row.
      if (result?.ok && again) {
        host.dispatchEvent(new document.defaultView.CustomEvent("vera:stash-next-note", {
          detail: { sectionId: state.sectionId, rowId: command.row.id },
        }));
      }
    } catch (error) {
      if (active === state) {
        state.busy = false;
        edits.refuseAction(error.message || "The note could not be saved.");
      }
    }
  }
  function showNote(trigger, sectionId, afterRowId = null) {
    const ui = node("div", undefined, { "data-z44-new-note": "" });
    const input = node("textarea", undefined, { "data-noteedit": "", rows: "1", placeholder: "Write a note",
      "aria-label": "Note text. Enter saves and adds the next note, Escape cancels." });
    ui.append(input);
    const state = start(trigger, "note", sectionId, ui);
    if (!state) return;
    Object.assign(state, { input, afterRowId });
    const tree = root()?.querySelector("[data-tree]");
    const block = tree?.querySelector(attribute("data-block", sectionId ?? "_top"));
    const after = afterRowId && block?.querySelector(attribute("data-sitem", afterRowId));
    if (after) after.after(ui);
    else if (sectionId === null) (block ?? tree)?.prepend(ui);
    else trigger.parentElement.before(ui);
    if (!ui.isConnected) { close(true); return; }
    input.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!state.busy) close(true); }
      else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault(); void saveNote(state, true);
      }
    });
    input.addEventListener("blur", () => { if (active === state && !state.busy) void saveNote(state, false); });
    input.focus();
  }
  function nextNote(event) {
    const { sectionId, rowId } = event.detail ?? {};
    const projection = projectZ44(model());
    const section = projection?.sections.find(item => item.id === sectionId);
    if (!writable() || !section?.entries.some(entry => entry.rowId === rowId && entry.kind === "note" && entry.parentRowId === null)) return;
    const trigger = root()?.querySelector(sectionId === null ? "[data-addnote]" : attribute("data-secnote", sectionId));
    if (trigger) showNote(trigger, sectionId, rowId);
  }
  function showMenu(trigger) {
    const menu = node("div", undefined, { "data-addmenu": "", role: "menu", "aria-label": "More ways to add" });
    const state = start(trigger, "menu", null, menu);
    if (!state) return;
    const clip = button("Add clip", { "data-addclip": "", role: "menuitem" }, () => {
      if (current(state)) showPicker(trigger, null);
      else close(true);
    });
    menu.append(clip);
    trigger.parentElement.append(menu);
    trigger.setAttribute("aria-expanded", "true");
    clip.focus();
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
  function pointerdown(event) {
    if (triggerFor(event.target) && writable()) {
      hold();
      pressTimer = document.defaultView.setTimeout(() => { if (!active) releaseHold(); }, 1000);
    } else if (active?.kind === "menu" && !active.ui.contains(event.target)) close();
  }
  function click(event) {
    const trigger = triggerFor(event.target);
    if (!trigger || !writable() || active?.busy) return;
    if (trigger === active?.trigger && active.kind === "menu") { close(true); return; }
    if (trigger.hasAttribute("data-addnotemenu")) showMenu(trigger);
    else if (trigger.hasAttribute("data-secclip")) showPicker(trigger, trigger.getAttribute("data-secclip"));
    else showNote(trigger, trigger.hasAttribute("data-secnote") ? trigger.getAttribute("data-secnote") : null);
  }
  function keydown(event) {
    if (active && active.kind !== "note" && event.key === "Escape" && !active.busy) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  }
  function focusin(event) {
    if (active?.kind === "menu" && event.target !== active.trigger && !active.ui.contains(event.target)) close();
  }
  host.addEventListener("click", click);
  host.addEventListener("vera:stash-next-note", nextNote);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("focusin", focusin);
  host.addEventListener("keydown", keydown);
  onResize?.(() => close());
  return () => {
    disposed = true;
    close();
    host.removeEventListener("click", click);
    host.removeEventListener("vera:stash-next-note", nextNote);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("focusin", focusin);
    host.removeEventListener("keydown", keydown);
  };
}
