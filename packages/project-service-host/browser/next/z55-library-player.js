import { appendImportMark } from "./library-import-mark.js";
import { mountFootagePlayer, savedYoutubeRange } from "../footage-player.js";
import { mountLibraryPlayback } from "./z55-library-playback.js";
import { ownedLibraryCard } from "./z41-library-footage.js";
import { APPROXIMATE_TIMES } from "./approximate-times.js";
import { createLibraryMediaRead } from "./z55-library-media.js";
import { libraryWords, setLibraryTrimOwner, libraryTrimMemory, selectedPointRange, refreshLibraryButtons } from "./z41-library-selection.js";
import { commitVerifiedTrim, createSelectedPointModel, createTrimModel, trimKey, verifiedDescription } from "./z55-library-trim-model.js";

const untrimmedHint = "Plays the logged range. Opening and closing changes nothing.";

export function previewTarget(target, root, keyboard = false) {
  if (keyboard) return target === root;
  if (target.closest("[data-fthumb], [data-ftitle]")) return true;
  return !target.closest("button, input, select, textarea, a, [role=button]:not([data-z41-card]), [data-flab], [data-fpill], [data-fplace]");
}

// The opener is the keyboard card stop or the existing pointer preview title.
export function previewOpener(root, keyboard) {
  return keyboard ? root : root.querySelector("[data-ftitle]");
}

// Library and Stash share the standard panel, header, close and resize chrome.
// The source-specific transport and write authority stay separate.
export function clipPlayerShell(doc, title, close) {
  const panel = doc.createElement("section");
  panel.className = "z55-player";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Clip player");
  panel.tabIndex = -1;
  function node(tag, cls, text, parent = panel) {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    parent.append(n);
    return n;
  }
  function button(text, parent, fn, aria) {
    const b = node("button", "", text, parent);
    b.type = "button";
    if (aria) b.setAttribute("aria-label", aria);
    if (fn) b.addEventListener("click", fn);
    return b;
  }
  const header = node("div", "z55-header");
  const heading = node("span", "", title, header);
  const closer = button("✕", header, close, "Close the clip player");
  return { panel, node, button, header, heading, closer };
}

export function positionClipPlayer({ frame, panel, header, resize, viewport, anchor, opener, alive,
    gesturing = () => false, trimHeight = () => null }) {
  const doc = panel.ownerDocument, view = doc.defaultView;
  const defaultWidth = () => viewport() === "1024x768" ? 440 : 520;
  const width = defaultWidth();
  let geometry = { width, left: anchor.getBoundingClientRect().left - width - 10, top: opener.getBoundingClientRect().top - 20 };
  let customWidth = false;
  function clamp() {
    if (gesturing() || !alive()) return;
    const bounds = frame.getBoundingClientRect();
    const left = Math.max(0, bounds.left) + 8, top = Math.max(0, bounds.top) + 8;
    const right = Math.min(view.innerWidth, bounds.right) - 8;
    const footer = doc.getElementById("next-footer")?.getBoundingClientRect();
    // #793: its trim controls stay clear of the Show contributions bar too.
    const bar = frame.querySelector("[data-cxbar]")?.getBoundingClientRect();
    const bottom = Math.min(view.innerHeight, bounds.bottom, footer?.top ?? view.innerHeight, bar?.height ? bar.top : view.innerHeight) - 8;
    const width = Math.min(Math.max(280, geometry.width), right - left);
    const frameHeight = Math.max(120, bottom - top);
    panel.style.maxHeight = Math.min(frameHeight, (!customWidth && trimHeight()) || frameHeight) + "px";
    panel.style.width = width + "px";
    panel.style.left = Math.max(left, Math.min(geometry.left, right - width)) + "px";
    panel.style.top = Math.max(top, Math.min(geometry.top, bottom - panel.offsetHeight)) + "px";
  }
  function drag(element, sizing) {
    element.addEventListener("pointerdown", e => {
      if (e.button !== 0 || (!sizing && e.target.closest("button"))) return;
      e.preventDefault(); element.setPointerCapture(e.pointerId);
      const box = panel.getBoundingClientRect();
      const start = { x: e.clientX, y: e.clientY, left: box.left, top: box.top, width: box.width };
      const move = ev => {
        if (ev.pointerId !== e.pointerId) return;
        if (sizing) customWidth = true;
        geometry = sizing ? { ...start, width: start.width + ev.clientX - start.x } :
          { ...start, left: start.left + ev.clientX - start.x, top: start.top + ev.clientY - start.y };
        clamp();
      };
      element.addEventListener("pointermove", move);
      element.addEventListener("lostpointercapture", () => element.removeEventListener("pointermove", move), { once: true });
    });
  }
  drag(header, false); drag(resize, true);
  resize.addEventListener("keydown", event => {
    if (!["ArrowLeft","ArrowRight"].includes(event.key)) return;
    event.preventDefault(); customWidth = true; geometry.width += event.key === "ArrowRight" ? 24 : -24; clamp();
  });
  const barMoved = () => { if (alive()) clamp(); else frame.removeEventListener("vera-contributions-bar", barMoved); };
  frame.addEventListener("vera-contributions-bar", barMoved);
  clamp();
  return { clamp, resize: () => { if (!customWidth) geometry.width = defaultWidth(); clamp(); } };
}

// A Stash pin is a saved row use, not a Library personal trim preference.
// Keep the existing authorized, version-checked saved-range transport here.
export function mountStashClipPlayer({ frame, viewport, anchor, opener, loadClip, onClose, title, picture, prepareTrim }) {
  const doc = frame.ownerDocument;
  const { panel, node, button, header, heading, closer } = clipPlayerShell(doc, title, null);
  panel.setAttribute("data-z55-stash-player", "");
  heading.setAttribute("data-footage-preview-title", "");
  closer.setAttribute("data-footage-preview-close", "");
  node("span", "z55-muted", "Stash · Saved clip");
  const stage = node("div", "z55-stage");
  const media = node("div", "z55-media", undefined, stage);
  media.setAttribute("data-footage-player-mount", "");
  if (picture) media.style.backgroundImage = picture;
  const stamp = node("span", "z55-time", "—", stage);
  const progress = node("div", "z55-progress");
  const bar = node("span", "", undefined, progress);
  const actions = node("div", "z55-actions");
  const play = button("Play saved range", actions, null);
  play.setAttribute("data-footage-play", "");
  const replay = button("Replay from start", actions, null);
  replay.setAttribute("data-footage-replay", "");
  play.hidden = replay.hidden = true;
  const rangeLabel = node("span", "z55-readout", "", actions);
  rangeLabel.setAttribute("data-footage-preview-range", "");
  const status = node("div", "z55-status", "Checking saved clip…");
  status.setAttribute("role", "status");
  status.setAttribute("data-footage-player-status", "");
  const controls = node("div", "z55-controls");
  const tools = node("div", "z55-actions", undefined, controls);
  controls.hidden = true;
  const draftLabel = node("span", "z55-readout", "", controls);
  const setIn = button("Set in", tools, () => setEdge("startFrame", presented));
  const setOut = button("Set out", tools, () => setEdge("endFrame", presented));
  const clearOut = button("Clear out", tools, () => setEdge("endFrame", trim.binding.loggedEndFrame));
  const save = button("Save trim", tools, saveTrim);
  const cancel = button("Cancel", tools, close);
  let saving = false, presented, lastTime, trim, draft;
  const frameTime = frame => {
    const { logged, binding } = trim;
    return (logged.exportStartMs + (frame - binding.loggedStartFrame) * (logged.exportEndMs - logged.exportStartMs) /
      (binding.loggedEndFrame - binding.loggedStartFrame)) / 1000;
  };
  function controlsChanged() {
    if (!draft || controls.hidden) return;
    const changed = draft.startFrame !== trim.range.startFrame ||
      draft.endFrame !== trim.range.startFrame + trim.range.durationFrames;
    setIn.disabled = saving || presented === undefined || presented >= draft.endFrame;
    setOut.disabled = saving || presented === undefined || presented <= draft.startFrame;
    clearOut.disabled = saving || draft.endFrame === trim.binding.loggedEndFrame;
    save.disabled = saving || !changed;
    cancel.disabled = closer.disabled = saving;
    draftLabel.textContent = changed ?
      "Trim: " + frameTime(draft.startFrame).toFixed(3) + "–" + frameTime(draft.endFrame).toFixed(3) + " s" : "";
  }
  function setEdge(edge, frame) {
    draft[edge] = frame;
    controlsChanged();
    geometry.clamp();
  }
  function close() {
    if (!saving) onClose();
  }
  const saveStatus = node("div", "z55-status");
  saveStatus.setAttribute("role", "status");
  async function loadTrim() {
    saveStatus.textContent = "Checking frame evidence…";
    const prepared = await prepareTrim().catch(() => null);
    if (!alive()) return;
    if (!prepared) {
      saveStatus.textContent = "Trim is unavailable without verified frames for this saved clip.";
      geometry.clamp();
      return;
    }
    trim = prepared;
    draft = { startFrame: trim.range.startFrame, endFrame: trim.range.startFrame + trim.range.durationFrames };
    if (lastTime !== undefined) showTime(lastTime);
    saveStatus.textContent = "";
    controls.hidden = false;
    controlsChanged();
    geometry.clamp();
  }
  async function saveTrim() {
    if (save.disabled) return;
    saving = true;
    controlsChanged();
    saveStatus.textContent = "Saving trim…";
    try {
      const result = await trim.save({ ...draft });
      if (!alive()) return;
      if (result?.ok) { onClose(); return; }
      saveStatus.textContent = result?.message || "The saved clip trim could not be confirmed.";
    } catch {
      if (alive()) saveStatus.textContent = "The saved clip trim could not be confirmed.";
    } finally {
      saving = false;
      if (alive()) { controlsChanged(); geometry.clamp(); }
    }
  }
  const resize = button("⤡", panel, () => {}, "Resize the clip player; arrow keys adjust width");
  resize.className = "z55-resize";
  let disposed = false, range;
  const alive = () => !disposed && panel.isConnected;
  function showTime(seconds) {
    if (!alive() || !range) return;
    lastTime = seconds;
    const ms = Math.max(range.startMs, Math.min(range.endMs, seconds * 1000));
    stamp.textContent = (ms / 1000).toFixed(1) + "s";
    bar.style.width = (100 * (ms - range.startMs) / (range.endMs - range.startMs)) + "%";
    if (draft) {
      const { binding, logged } = trim;
      presented = binding.loggedStartFrame + Math.round((ms - logged.exportStartMs) *
        (binding.loggedEndFrame - binding.loggedStartFrame) / (logged.exportEndMs - logged.exportStartMs));
      controlsChanged();
    }
  }
  // Loading the embed temporarily disables Play. Keep keyboard focus inside
  // the Stash player instead of letting the browser drop it onto <body>, where
  // Escape would no longer reach the panel. Do not steal focus on replay.
  play.addEventListener("click", () => {
    if (doc.activeElement === play && !media.querySelector("iframe")) panel.focus({ preventScroll: true });
  }, true);
  const player = mountFootagePlayer(panel, { onClose: close, onTime: showTime });
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
  });
  frame.append(panel);
  const geometry = positionClipPlayer({ frame, panel, header, resize, viewport, anchor, opener, alive });
  panel.focus();
  void Promise.resolve().then(loadClip).then(clip => {
    if (!alive()) return;
    if (!clip) { status.textContent = "The saved clip version is unavailable from Research."; return; }
    range = savedYoutubeRange(clip);
    // Showing a clip hides the panel for a moment, which drops focus onto
    // <body>, where Escape would no longer reach the player.
    const focused = panel.contains(doc.activeElement) ? doc.activeElement : null;
    player.show(clip);
    if (focused && doc.activeElement !== focused) focused.focus({ preventScroll: true });
    play.hidden = false;
    if (range && prepareTrim) void loadTrim();
    geometry.clamp();
  }).catch(() => { if (alive()) status.textContent = "Research could not load this saved clip."; });
  return { resize: geometry.resize, saving: () => saving, destroy() { disposed = true; player.hide(); panel.remove(); } };
}

// The same logged clip at the same range, however often the script now uses it.
const sameClip = (a, b) => !!a && a.clipId === b.clipId && a.projectId === b.projectId &&
  a.clipVersion === b.clipVersion && a.startMs === b.startMs && a.endMs === b.endMs;

// One player per mounted Library. Actual card objects, not DOM identity strings,
// select the exact authenticated catalog request.
export function mountLibraryPlayer(ctx) {
  const list = ctx.slots.get("libraryFootage");
  let saved = ctx.savedProject;
  if (!list || !saved?.actorId || !saved.requestHeaders) return;
  const doc = ctx.document, view = doc.defaultView;
  const projectId = saved.project.projectId;
  const scriptModel = () => ctx.edits?.state()?.document ?? saved.head.document;
  setLibraryTrimOwner(doc, saved.actorId, scriptModel());
  let current;
  let browserStorage;
  try { browserStorage = view.localStorage; } catch { /* session-only trim */ }
  const session = new Map();
  // A completed edit still being verified, by trim key. It outlives its player.
  const saving = new Map();
  let persistent = Boolean(browserStorage);
  const storage = {
    getItem(key) {
      if (session.has(key)) return session.get(key);
      try { return browserStorage?.getItem(key) ?? null; } catch { persistent = false; return null; }
    },
    setItem(key, value) {
      session.set(key, value);
      try { browserStorage?.setItem(key, value); } catch { persistent = false; }
    },
  };
  const canTrim = ["producer", "editor"].includes(saved.headerContext?.role);
  function close(restore = true) {
    const old = current;
    if (!old) return;
    current = null;
    old.abort.abort();
    if (!old.saving) old.model?.cancel();
    old.transport?.clear();
    old.panel.remove();
    if (restore && old.opener?.isConnected) old.opener.focus();
  }
  function activate(event) {
    const root = event.target?.closest?.("[data-z55-preview]");
    if (!root || !list.contains(root) || root.hasAttribute("data-z40-hidden") ||
        (event.type === "keydown" && event.key !== "Enter") ||
        !previewTarget(event.target, root, event.type === "keydown")) return;
    const card = ownedLibraryCard(root);
    if (!card || !saved.libraryFootage.cards.includes(card)) return;
    event.preventDefault();
    event.stopPropagation();
    close(false);
    const key = trimKey(saved.actorId, projectId, card);
    if (!key) return;
    const { panel, node, button, header } = clipPlayerShell(doc, card.title, () => close());
    const state = { panel, root, opener: previewOpener(root, event.type === "keydown"), abort: new AbortController(), card };
    current = state;
    const read = createLibraryMediaRead({ requestHeaders: saved.requestHeaders, actorId: saved.actorId, role: saved.headerContext?.role, projectId, card });
    const alive = () => current === state && !state.abort.signal.aborted;
    const meta = node("span", "z55-muted", "Library · Logged clip");
    appendImportMark(doc, meta, card.importMark);
    if (card.approximateTimes) {
      const approximate = node("div", "z55-approximate");
      node("span", "", "⚠\uFE0E", approximate).setAttribute("aria-hidden", "true");
      node("span", "", APPROXIMATE_TIMES, approximate).id = "z55-approximate";
      // Opening moves focus to the dialog, which then reads the sentence out.
      panel.setAttribute("aria-describedby", "z55-approximate");
    }
    const stage = node("div", "z55-stage");
    const media = node("div", "z55-media", undefined, stage);
    const stamp = node("span", "z55-time", "—", stage);
    const progress = node("div", "z55-progress");
    const bar = node("span", "", undefined, progress);
    const actions = node("div", "z55-actions");
    const play = button("▶ Play", actions, togglePlayback);
    const rangeLabel = node("span", "z55-readout", "", actions);
    const trim = button("Hide trim", actions, () => {
      if (!state.model || pending || gesture) return;
      expanded = !expanded;
      controls.hidden = !expanded;
      trim.textContent = expanded ? "Hide trim" : "Trim";
      trim.setAttribute("aria-expanded", String(expanded));
      clamp(); seek(expanded ? position : state.model.committed().start);
    });
    trim.dataset.playerTrimbtn = "1";
    trim.setAttribute("aria-expanded", "true");
    trim.setAttribute("aria-controls", "trim-controls");
    const status = node("div", "z55-status", "Checking verified media…");
    status.setAttribute("role", "status");
    const controls = node("div", "z55-controls");
    controls.id = "trim-controls";
    const tools = node("div", "z55-actions z55-tools", undefined, controls);
    const setIn = button("Set in", tools, () => { if (presented !== null) change("start", presented); }, "Set in");
    const setOut = button("Set out", tools, () => { if (presented !== null) change("end", presented + 1); }, "Set out");
    const wordsLabel = node("span", "z55-selected-words", "", controls);
    wordsLabel.hidden = true;
    const clearOut = button("Clear out", tools, () => change("end", description.totalFrames));
    const track = node("div", "z55-track", undefined, controls);
    track.dataset.trimtrack = "1";
    const selected = node("span", "z55-selection", undefined, track);
    const inHandle = button("", track, () => {}, "Trim in");
    const outHandle = button("", track, () => {}, "Trim out");
    inHandle.className = "z55-handle"; outHandle.className = "z55-handle";
    const head = node("span", "z55-head", undefined, track);
    const readout = node("span", "z55-readout", "", controls);
    const source = node("div", "z55-source", undefined, controls);
    const caption = node("span", "z55-muted", "Source transcript", source);
    const transcript = node("div", "z55-transcript", "", source);
    transcript.dataset.trbox = "1";
    const note = node("span", "z55-muted", "Timing unavailable; showing saved transcript.", source);
    const hint = node("span", "z55-muted", untrimmedHint);
    const resize = button("⤡", panel, () => {}, "Resize the clip player; arrow keys adjust width");
    resize.className = "z55-resize";
    let description, position = 0, presented = null, expanded = canTrim, pending = false, gesture;
    let normalModel, selectedModel, selectedMemory, entry;
    function useSelection() {
      if (!normalModel || pending || gesture) return;
      const held = canTrim && libraryWords(doc, scriptModel());
      entry = libraryTrimMemory(doc, scriptModel(), card, description, normalModel.committed(), held);
      if (held && entry?.selected) {
        if (selectedMemory !== entry.selected) {
          selectedMemory = entry.selected;
          selectedModel = createSelectedPointModel(description, selectedMemory);
        }
        state.model = selectedModel;
      } else state.model = normalModel;
      return held;
    }
    const selectedMode = () => !!selectedModel && state.model === selectedModel;
    function displayedRange() {
      const held = libraryWords(doc, scriptModel());
      const r = state.model.range();
      if (!selectedMode() || !held) return { ...r, shortfall: 0 };
      return selectedPointRange(selectedModel.point(), description.totalFrames, held.tokens.length, saved.runtimePace?.wpm, description.frameRate);
    }
    state.refreshWords = () => { if (alive() && normalModel && state.model && !pending && !gesture) { useSelection(); draw(); clamp(); } };
    const buttons = [play, trim, setIn, setOut, clearOut, inHandle, outHandle];
    trim.hidden = !canTrim; controls.hidden = !canTrim;
    trim.setAttribute("aria-expanded", String(expanded));
    function available(on) {
      for (const b of buttons) {
        // Native disabled blurs a focused trim handle. Only a valid editor's
        // verification window uses aria-disabled; change/drag still guard pending.
        const verifyingHandle = !on && pending && state.model && canTrim &&
          (b === inHandle || b === outHandle);
        b.disabled = !verifyingHandle && (!on || (b !== play && !canTrim));
        if (verifyingHandle) b.setAttribute("aria-disabled", "true");
        else b.removeAttribute("aria-disabled");
      }
    }
    available(false);
    function fail() {
      if (!alive()) return;
      state.model?.cancel();
      state.model = null; gesture = null; presented = null;
      state.transport?.clear();
      delete panel.dataset.z55Frame; delete panel.dataset.z55StartFrame; delete panel.dataset.z55EndFrame;
      transcript.textContent = "";
      note.textContent = "";
      readout.textContent = ""; rangeLabel.textContent = ""; stamp.textContent = "—";
      status.textContent = "Verified Library media unavailable. Close and reopen to retry.";
      available(false);
    }
    function seconds(n) { return (n * description.frameRate.denominator / description.frameRate.numerator).toFixed(1) + "s"; }
    function draw() {
      if (!state.model) return;
      const r = displayedRange(), total = description.totalFrames;
      const held = selectedMode() && libraryWords(doc, scriptModel());
      wordsLabel.hidden = !held;
      wordsLabel.textContent = held ? "Selected words: “" + held.target.range.text.slice(held.target.range.startOffset, held.target.range.endOffset) + "”" : "";
      wordsLabel.title = wordsLabel.textContent;
      tools.classList.toggle("z55-three-point", Boolean(held));
      const pinned = held && selectedModel.point().edge;
      tools.dataset.pinnedEdge = pinned || "";
      setIn.textContent = held ? "Set in · " + seconds(r.start) + " · " + (pinned === "start" ? "◆ You set this" : "VERA works this out") : "Set in";
      setOut.textContent = held ? "Set out · " + seconds(r.end) + " · " + (pinned === "end" ? "◆ You set this" : "VERA works this out") : "Set out";
      clearOut.hidden = Boolean(held);
      if (held) hint.textContent = r.shortfall ? "⚠ " + seconds(r.shortfall) + " too short for selected words" :
        "Selected words determine length. Set either point; VERA works out the other.";
      else { const retained = normalModel?.committed();
        hint.textContent = retained && (retained.start || retained.end !== total) ? "Plays your latest trim for this clip. Opening and closing changes nothing." : untrimmedHint; }
      panel.dataset.z55StartFrame = String(r.start); panel.dataset.z55EndFrame = String(r.end);
      if (presented === null) delete panel.dataset.z55Frame;
      else panel.dataset.z55Frame = String(presented);
      const percent = n => (100 * n / total) + "%";
      selected.style.left = percent(r.start); selected.style.width = percent(r.end - r.start);
      inHandle.style.left = percent(r.start); outHandle.style.left = percent(r.end);
      head.style.left = percent(position); bar.style.width = percent(position);
      stamp.textContent = presented === null ? "—" : seconds(presented);
      setIn.disabled = pending || !canTrim || presented === null;
      setOut.disabled = setIn.disabled;
      outHandle.disabled = pending || !canTrim;
      readout.textContent = seconds(total) + " logged · in " + seconds(r.start) + " · out " + seconds(r.end) +
        " · " + seconds(r.end - r.start) + " selected";
      rangeLabel.textContent = expanded ? "auditioning 0.0s – " + seconds(total) +
        " (whole logged clip) · trim " + seconds(r.start).slice(0, -1) + "–" + seconds(r.end) :
        "playing " + seconds(r.start) + " – " + seconds(r.end) + " of " + seconds(total) + " logged";
      for (const [handle, edge] of [[inHandle,"start"], [outHandle,"end"]]) {
        handle.setAttribute("role", "slider");
        handle.setAttribute("aria-label", "Trim " + (edge === "start" ? "in" : "out"));
        handle.setAttribute("aria-valuemin", String(edge === "start" ? 0 : held ? 1 : r.start + 1));
        handle.setAttribute("aria-valuemax", String(edge === "start" ? (held ? total - 1 : r.end - 1) : total));
        handle.setAttribute("aria-valuenow", String(r[edge]));
        handle.setAttribute("aria-valuetext", seconds(r[edge]) + ", frame " + r[edge]);
      }
      for (const word of transcript.querySelectorAll("[data-trw]")) {
        const entry = description.transcriptTiming.entries[Number(word.dataset.trw)];
        word.classList.toggle("z55-in-range", entry.startFrame < r.end && entry.endFrame > r.start);
      }
    }
    state.transport = mountLibraryPlayback(media, (action, fields, signal) =>
      read(action, fields, AbortSignal.any([signal, state.abort.signal])),
      frame => { if (!alive()) return; presented = frame; if (frame !== null) position = frame; draw(); },
      message => { if (alive()) status.textContent = message; },
      playing => { if (alive()) { media.dataset.youtubePlaying = String(playing); play.textContent = playing ? "◼ Pause" : "▶ Play"; play.setAttribute("aria-pressed", String(playing)); } },
      // Playback keeps reading while a finished trim is verified. That check
      // reads fresh authority and media itself, then loads a frame or fails.
      () => { if (!pending) fail(); });
    function seek(frame) {
      if (!alive() || !state.model || pending || gesture) return;
      const range = expanded ? { start: 0, end: description.totalFrames } : displayedRange();
      position = Math.max(range.start, Math.min(range.end - 1, frame));
      draw();
      void state.transport.load("frame", { start: position, end: position + 1 }, description.frameRate, position).catch(fail);
    }
    function togglePlayback() {
      if (!state.model || pending || gesture || state.transport.toggle()) return;
      const range = expanded ? { start: 0, end: description.totalFrames } : displayedRange();
      const playbackBounds = { start: position >= range.start && position < range.end - 1 ? position : range.start, end: range.end };
      void state.transport.load("segment", playbackBounds, description.frameRate).catch(fail);
    }
    async function commit() {
      if (!canTrim || !state.model || pending || !alive()) return;
      pending = true; available(false);
      try {
        const model = state.model;
        // Closing the player must not drop a finished edit, so this read is not
        // tied to the dialog's abort signal (the request has its own timeout).
        state.saving = commitVerifiedTrim({ read, card, description, model, signal: new AbortController().signal,
          isCurrent: () => state.model === model });
        const memory = selectedMemory;
        const selectedEdit = model === selectedModel;
        const retainedEntry = entry;
        const completed = state.saving.then(ok => {
          if (ok && retainedEntry) {
            if (selectedEdit && retainedEntry.selected === memory) Object.assign(memory, model.committedPoint());
            if (!selectedEdit) retainedEntry.normal = model.committed();
          }
          return ok;
        }, () => false);
        if (retainedEntry) retainedEntry.pending = completed;
        saving.set(key, completed);
        if (!await completed) { fail(); return; }
        refreshLibraryButtons(doc, scriptModel(), saved.runtimePace?.wpm);
        if (!alive()) return;
        const retained = model.committed();
        hint.textContent = retained.start || retained.end !== description.totalFrames ? (persistent ?
          "Plays your latest trim for this clip. Opening and closing changes nothing." :
          "Trim retained for this page only; browser storage unavailable.") : untrimmedHint;
        draw();
      } catch { fail(); }
      finally {
        pending = false;
        state.saving = null;
        if (alive() && state.model) { useSelection(); available(true); draw(); if (presented === null) seek(position); }
      }
    }
    function change(edge, frame) {
      if (!canTrim || !state.model || pending || gesture) return;
      state.model.begin(); state.model.update(edge, frame); draw(); void commit();
    }
    const trackFrame = event => {
      const box = track.getBoundingClientRect();
      return Math.round((event.clientX - box.left - track.clientLeft) / track.clientWidth * description.totalFrames);
    };
    for (const [handle, edge] of [[inHandle,"start"], [outHandle,"end"]]) {
      handle.addEventListener("pointerdown", event => {
        if (!canTrim || !state.model || pending || event.button !== 0) return;
        event.preventDefault(); handle.focus(); handle.setPointerCapture(event.pointerId);
        state.model.begin(); gesture = { edge, id: event.pointerId, handle };
        state.transport.clear(); presented = null; draw();
      });
      handle.addEventListener("pointermove", event => {
        if (!state.model || gesture?.id !== event.pointerId || gesture.handle !== handle) return;
        state.model.update(edge, trackFrame(event)); draw();
      });
      handle.addEventListener("pointerup", event => {
        if (gesture?.id !== event.pointerId || gesture.handle !== handle) return;
        gesture = null; clamp(); void commit();
      });
      function cancelGesture() {
        if (gesture?.handle !== handle) return;
        gesture = null; state.model?.cancel(); draw(); clamp(); seek(position);
      }
      handle.addEventListener("pointercancel", cancelGesture);
      handle.addEventListener("lostpointercapture", cancelGesture);
      handle.addEventListener("keydown", event => {
        if (!state.model || !["ArrowLeft","ArrowRight"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        change(edge, displayedRange()[edge] + (event.key === "ArrowRight" ? 1 : -1));
      });
    }
    track.addEventListener("pointerdown", event => {
      if (state.model && !pending && event.target !== inHandle && event.target !== outHandle) seek(trackFrame(event));
    });
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (gesture) { gesture = null; state.model?.cancel(); draw(); clamp(); seek(position); }
        else close();
      } else if (event.key === " " && event.target === panel) { event.preventDefault(); togglePlayback(); }
      else if ((event.target === panel || event.target === play) && ["arrowleft","arrowright","i","o"].includes(event.key.toLowerCase()) && state.model && !pending) {
        event.preventDefault();
        if (event.key.toLowerCase() === "i") { if (presented !== null) change("start", presented); }
        else if (event.key.toLowerCase() === "o") { if (presented !== null) change("end", presented + 1); }
        else seek(position + (event.key === "ArrowRight" ? 1 : -1));
      }
    });
    ctx.frame.append(panel);
    const geometry = positionClipPlayer({ frame: ctx.frame, panel, header, resize, viewport: ctx.viewport,
      anchor: list, opener: root, alive, gesturing: () => Boolean(gesture), trimHeight: () => {
        if (!expanded || !state.model) return null;
        const notice = panel.querySelector(".z55-approximate");
        return 543 + Math.max(0, view.innerHeight - 800) + (notice ? notice.offsetHeight + 8 : 0);
      } });
    function clamp() { geometry.clamp(); }
    state.clamp = geometry.resize;
    panel.focus();
    void (async () => {
      try {
        description = verifiedDescription(card, await read("describe", {}, state.abort.signal));
        if (!alive()) return;
        if (!description) { fail(); return; }
        await saving.get(key);
        if (!alive()) return;
        normalModel = createTrimModel(description, key, storage);
        state.model = normalModel;
        useSelection();
        refreshLibraryButtons(doc, scriptModel(), saved.runtimePace?.wpm);
        position = state.model.committed().start;
        const initial = state.model.committed();
        if (initial.start || initial.end !== description.totalFrames) hint.textContent = persistent ?
          "Plays your latest trim for this clip. Opening and closing changes nothing." :
          "Trim retained for this page only; browser storage unavailable.";
        transcript.textContent = card.transcript;
        const timing = description.transcriptTiming;
        if (timing?.entries.length) {
          transcript.replaceChildren();
          timing.entries.forEach((entry, index) => {
            const word = button(entry.text, transcript, () => seek(entry.startFrame), "Seek to " + seconds(entry.startFrame) + ": " + entry.text);
            word.dataset.trw = String(index);
          });
          caption.textContent = "Source transcript · activate " + (timing.precision === "word" ? "a word" : "a caption") + " to seek";
          note.textContent = timing.precision === "cue" ? "Approximate caption timing." : "Matched word timing.";
        }
        available(true); draw(); clamp(); seek(position);
      } catch { fail(); }
    })();
  }
  const wordsChanged = () => current?.refreshWords?.();
  doc.addEventListener("vera:library-words", wordsChanged);
  list.addEventListener("click", activate);
  list.addEventListener("keydown", activate);
  // A resize can replace card nodes but not their catalog owner. A hidden or
  // removed clip closes and cancels; never resurrect the old player.
  const follow = () => {
    if (!current) return;
    if (!current.root.isConnected) {
      const replacement = [...list.querySelectorAll("[data-z55-preview]")].find(root => sameClip(ownedLibraryCard(root), current.card));
      if (!replacement) { close(false); return; }
      const keyboardOpener = current.opener === current.root;
      current.root = replacement;
      current.opener = previewOpener(replacement, keyboardOpener);
    }
    if (current.root.closest("[data-z40-hidden], [hidden]")) close(false);
  };
  // A script redraw takes the cards away and draws them again with their new use counts.
  const observer = new view.MutationObserver(() => { if (!ctx.scriptRemountToken) follow(); });
  ctx.onScriptRedraw?.(() => { saved = ctx.savedProject; follow(); });
  observer.observe(ctx.frame, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-z40-hidden", "hidden"] });
  ctx.onResize(() => current?.clamp());
  ctx.defer(() => { doc.removeEventListener("vera:library-words", wordsChanged); observer.disconnect(); list.removeEventListener("click", activate); list.removeEventListener("keydown", activate); close(false); });
}
