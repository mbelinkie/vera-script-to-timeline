import {
  blockEdgeHit, buildGeometry, clampSource, highlightSupportTarget, endStopTransition, cameraDisplayLane, layoutLane, nearestWordEdge, playbackRange, stepWord,
  timeDisplay, timeToX, validateTimelineState, wordAction, wordAt, wordSeek, xToTime,
} from "./youtube-timeline-model.js";
import { transitionTrimStatus } from "./youtube-trim-projection.js";

const prefix = "youtube-timeline";
const px = value => `${value}px`;
const kinds = ["camera", "highlight"];
const PAGE_WIDTH = 1280;
// One framing choice with a small picture of this page (#2004).
export function presetButton(doc, preset, src) {
  const node = doc.createElement("button"), shot = doc.createElement("span");
  node.type = "button"; node.className = "yt-preset"; shot.className = "yt-preset__shot";
  if (preset.crop) {
    const { x, y, width } = preset.crop, img = doc.createElement("img");
    img.src = src; img.alt = ""; img.draggable = false;
    img.style.width = 100 * PAGE_WIDTH / width + "%";
    img.style.left = -100 * x / width + "%";
    img.style.top = -100 * y / (width * 9 / 16) + "%";
    shot.append(img);
  }
  node.append(shot, preset.name); node.dataset.preset = preset.key;
  return node;
}
const kindLabel = kind => kind === "camera" ? "camera frame" : "highlight";

/**
 * Controlled word timeline. Parent supplies immutable source-clock snapshots
 * and handles intents. Load youtube-timeline.css separately.
 */
export function mountYoutubeTimeline(root, initialState, callbacks) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const abort = new win.AbortController();
  const listen = (target, type, listener) =>
    target.addEventListener(type, listener, { signal: abort.signal });
  const make = (tag, cls, text) => {
    const element = doc.createElement(tag);
    element.className = `${prefix}__${cls}`;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (cls, text) => {
    const element = make("button", cls, text);
    element.type = "button";
    return element;
  };

  const surface = doc.createElement("section");
  surface.className = prefix;
  surface.setAttribute("aria-label", "YouTube word timeline");
  const toolbar = make("div", "toolbar");
  const play = button("control", "Play");
  const time = make("div", "time");
  const elapsed = make("div", "elapsed");
  const source = make("div", "source");
  time.append(elapsed, source);
  const addButtons = Object.fromEntries(kinds.map(kind => [kind, button("control", `Add ${kindLabel(kind)}`)]));
  toolbar.append(play, time, addButtons.camera, addButtons.highlight);
  const choice = make("div", "choice");
  const guidance = make("span", "guidance");
  guidance.setAttribute("role", "status");
  const cancel = button("control", "Cancel");
  choice.append(guidance, cancel);
  choice.hidden = true;
  const status = make("div", "status");
  status.setAttribute("role", "status");
  const viewport = make("div", "scroll");
  viewport.tabIndex = 0;
  viewport.setAttribute("aria-label", "Scroll word timeline");
  const track = make("div", "track");
  const scrub = make("div", "scrub");
  scrub.tabIndex = 0;
  scrub.setAttribute("role", "slider");
  scrub.setAttribute("aria-label", "Source time");
  const pinned = make("div", "pinned");
  const headerPlayhead = make("div", "header-playhead");
  headerPlayhead.setAttribute("aria-hidden", "true");
  const words = make("div", "words");
  words.setAttribute("aria-label", "Words");
  const camera = make("div", "lane");
  camera.setAttribute("aria-label", "Camera lane");
  camera.tabIndex = -1;
  const highlights = make("div", "lane");
  highlights.setAttribute("aria-label", "Highlight lane");
  highlights.tabIndex = -1;
  const before = make("div", "excluded");
  const after = make("div", "excluded");
  const playhead = make("div", "playhead");
  playhead.setAttribute("aria-hidden", "true");
  const inMark = make("div", "trim", "In");
  const outMark = make("div", "trim", "Out");
  outMark.classList.add("is-out");
  const headerBefore = make("div", "excluded"), headerAfter = make("div", "excluded");
  const headerIn = make("div", "header-trim", "In"), headerOut = make("div", "header-trim", "Out");
  headerOut.classList.add("is-out");
  pinned.append(headerBefore, headerAfter, scrub, words, headerIn, headerOut, headerPlayhead);
  track.append(before, after, pinned,
    make("div", "lane-label", "Camera"), camera,
    make("div", "lane-label", "Highlights"), highlights, inMark, outMark, playhead);
  viewport.append(track);
  const menu = make("div", "menu");
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", "Word actions");
  const menuButtons = Object.fromEntries(kinds.map(kind => [kind, button("control", `Add ${kindLabel(kind)}`)]));
  const menuReason = make("div", "menu-reason");
  // "Add camera frame" offers the page's framings directly: here for the clicked word, and in
  // a bar above its button, where the word is chosen second. Without framings both stay as they were.
  const presetSet = pick => {
    const title = make("div", "menu-title", "Add camera frame"), grid = make("div", "presets"), reason = make("div", "menu-reason");
    grid.classList.add("yt-presets");
    const nodes = [];
    return { parts: [title, grid, reason], nodes, fill(framings) {
      for (const part of [title, grid]) part.hidden = !framings;
      nodes.length = 0;
      for (const choice of framings?.choices ?? []) {
        const node = presetButton(doc, choice, framings.src);
        node.disabled = !choice.crop;
        listen(node, "click", () => pick(choice));
        nodes.push(node);
      }
      grid.replaceChildren(...nodes);
      reason.textContent = framings?.choices.find(choice => choice.reason)?.reason ?? "";
      reason.hidden = !reason.textContent;
    } };
  };
  const wordPresets = presetSet(choice => add(menuWord, "camera", choice));
  const barPresets = presetSet(choice => {
    bar.hidden = true; chosenPreset = choice; mode = "camera"; refreshChoice(); focus(addButtons.camera);
  });
  const bar = make("div", "menu");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Choose a framing");
  bar.append(...barPresets.parts);
  bar.hidden = true;
  menu.append(...wordPresets.parts, menuButtons.camera, menuButtons.highlight, menuReason);
  menu.hidden = true;
  const probe = make("span", "probe");
  probe.setAttribute("aria-hidden", "true");
  surface.append(toolbar, choice, status, viewport, menu, bar, probe);
  root.append(surface);

  let disposed = false, state = null, geometry = null, structure = null;
  let framings = null, chosenPreset = null;
  let mode = null, menuWord = null, current = null, latched = false;
  let wordNodes = new Map(), laneNodes = [], edgeNodes = [], drag = null, edgeDrag = null;
  let pairNodes = [], consumedClick = null, edgeFocus = null;

  const canSeek = () => !!(state?.clockAvailable && state.words.length && geometry);
  const canPlay = () => !!(canSeek() && playbackRange(state, state.sourceTimeSeconds));
  const canAdd = (id, kind) => wordAction(state, id, kind, state?.editable);
  const anyAdd = kind => !!state?.editable && state.words.some(word => canAdd(word.id, kind));
  const focus = element => {
    if (element?.isConnected && !element.disabled && !element.hidden) element.focus({ preventScroll: true });
  };

  const menuControls = () => [...wordPresets.nodes, menuButtons.camera, menuButtons.highlight];
  const firstControl = () => menuControls().find(control => !control.disabled && !control.hidden);
  function showFramings(next) {
    if (JSON.stringify(next) === JSON.stringify(framings)) return;
    framings = next;
    menuButtons.camera.hidden = !!framings;
    for (const set of [wordPresets, barPresets]) set.fill(framings);
    if (!framings) { chosenPreset = null; bar.hidden = true; }
  }

  function closeMenu(restore = false) {
    const old = menuWord;
    menuWord = null;
    menu.hidden = true;
    if (restore && old !== null) focus(wordNodes.get(old));
  }

  // A save makes everything read-only for a moment. Controls it blocks use aria-disabled and refuse
  // the action: disabling the focused one would send focus, and the next Undo key, to the page behind.
  function refreshChoice() {
    for (const kind of kinds) {
      addButtons[kind].setAttribute("aria-disabled", String(!anyAdd(kind)));
      addButtons[kind].setAttribute("aria-pressed", String(mode === kind));
    }
    choice.hidden = mode === null;
    guidance.textContent = mode === null ? "" : `Choose a word for ${mode === "camera" && chosenPreset ? chosenPreset.name : "the " + kindLabel(mode)}.`;
    for (const [id, node] of wordNodes) {
      const eligible = mode !== null && canAdd(id, mode);
      const excluded = wordSeek(state, id) === null;
      node.classList.toggle("is-eligible", eligible);
      node.classList.toggle("is-excluded", excluded);
      node.disabled = excluded || (mode !== null ? !eligible : !canSeek() && !kinds.some(kind => wordAction(state, id, kind, true)));
      node.setAttribute("aria-disabled", String(node.disabled || (!canSeek() && !kinds.some(kind => canAdd(id, kind)))));
    }
  }

  function clearMode(restore = false) {
    const old = mode;
    mode = null; chosenPreset = null; bar.hidden = true;
    refreshChoice();
    if (restore && old !== null) focus(addButtons[old]);
  }

  function positionMenu() {
    if (menuWord === null) return;
    const node = wordNodes.get(menuWord);
    if (!node || node.disabled) { closeMenu(); return; }
    const r = node.getBoundingClientRect(), v = viewport.getBoundingClientRect();
    if (r.right <= v.left || r.left >= v.right) { closeMenu(); return; }
    const s = surface.getBoundingClientRect();
    menu.style.left = px(Math.max(0, Math.min(r.left - s.left, surface.clientWidth - menu.offsetWidth)));
    // The framings make a taller menu: open upward when there is no room below the word.
    const below = menu.offsetHeight <= win.innerHeight - r.bottom - 8;
    menu.style.top = px(framings && !below ? r.top - s.top - menu.offsetHeight : r.bottom - s.top);
  }

  function refreshMenu() {
    if (menuWord === null) return;
    if (!state?.editable || wordSeek(state, menuWord) === null) { closeMenu(true); return; }
    const hadFocus = menu.contains(doc.activeElement);
    for (const kind of kinds) {
      const control = menuButtons[kind];
      control.disabled = !canAdd(menuWord, kind);
      const word = state.words.find(w => w.id === menuWord);
      control.title = !control.disabled ? "" : word?.startSeconds < state.use.startSeconds
        ? "Word starts before In" : kind === "camera" ? "Camera frame overlaps an existing hold" : "Word is outside the use range";
      control.setAttribute("aria-label", control.disabled ? `Add ${kindLabel(kind)} — ${control.title}` : `Add ${kindLabel(kind)}`);
    }
    wordPresets.nodes.forEach((node, i) => {
      node.disabled = menuButtons.camera.disabled || !framings.choices[i].crop;
      node.title = menuButtons.camera.title;
    });
    menuReason.textContent = menuButtons.camera.title || menuButtons.highlight.title;
    menuReason.hidden = !menuReason.textContent;
    positionMenu();
    if (!menu.hidden && hadFocus && (!menu.contains(doc.activeElement) || doc.activeElement.disabled)) {
      focus(firstControl() ?? wordNodes.get(menuWord));
    }
  }

  function reveal(sourceSeconds) { revealX(timeToX(geometry, sourceSeconds)); }
  function revealX(x) {
    if (x === null) return;
    const width = viewport.clientWidth;
    const left = viewport.scrollLeft;
    const margin = Math.min(20, width / 4);
    if (x < left + margin) viewport.scrollLeft = Math.max(0, x - margin);
    else if (x > left + width - margin) viewport.scrollLeft = x - width + margin;
  }

  function seek(resolve, pauseFirst = true) {
    if (disposed || !canSeek() || resolve(state) === null) return;
    if (pauseFirst && state.playing) callbacks.onPause();
    // Pause may synchronously update or dispose the parent-owned surface.
    if (disposed || !canSeek()) return;
    const value = clampSource(state.use, resolve(state));
    if (value === null) return;
    reveal(value);
    callbacks.onSeek(value);
  }

  function add(id, kind, preset = kind === "camera" ? chosenPreset : null) {
    if (disposed || !canAdd(id, kind)) return;
    const fromChoice = mode !== null;
    closeMenu(!fromChoice);
    clearMode(fromChoice);
    callbacks.onAdd({ kind, wordId: id, ...(preset ? { preset: preset.key } : {}) });
  }

  function activateWord(id) {
    if (disposed || wordSeek(state, id) === null) return;
    if (mode !== null) { add(id, mode); return; }
    closeMenu();
    seek(model => wordSeek(model, id));
    if (disposed || !state?.editable || wordSeek(state, id) === null) return;
    menuWord = id;
    menu.hidden = false;
    refreshMenu();
    if (!menu.hidden) focus(firstControl() ?? wordNodes.get(id));
  }

  function togglePlay() {
    if (disposed || !canPlay()) return;
    if (state.playing) callbacks.onPause();
    else if (canSeek()) {
      const range = playbackRange(state, state.sourceTimeSeconds);
      reveal(range.startSeconds);
      callbacks.onPlay(range.startSeconds, range.endSeconds);
    }
  }

  function step(direction) {
    seek(model => stepWord(model, model.sourceTimeSeconds, direction));
  }

  function place(element, start, end) {
    const x = timeToX(geometry, start);
    element.style.left = px(x);
    if (end !== undefined) element.style.width = px(timeToX(geometry, end) - x);
  }

  function revealRow(selection) {
    const row = selection?.kind === "transition"
      ? pairNodes.find(item => item.pair.from === selection.from && item.pair.to === selection.to)?.node
      : laneNodes.find(item => item.kind === selection?.kind && item.id === selection.id)?.node;
    if (!row) return;
    const bounds = row.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    const top = pinned.getBoundingClientRect().bottom;
    const bottom = view.top + viewport.clientHeight;
    if (bounds.top < top) viewport.scrollTop -= top - bounds.top;
    else if (bounds.bottom > bottom) viewport.scrollTop += bounds.bottom - bottom;
  }

  function renderLayout() {
    const active = doc.activeElement;
    const focusedWord = [...wordNodes].find(([, node]) => node === active)?.[0];
    const focusedLane = laneNodes.find(({ node }) => node === active);
    const focusedEdge = edgeNodes.find(({ node }) => node === active);
    const focusedPair = pairNodes.find(({ node }) => node === active);
    const left = viewport.scrollLeft, top = viewport.scrollTop;
    wordNodes = new Map();
    laneNodes = [];
    edgeNodes = []; pairNodes = [];
    current = null;
    words.replaceChildren();
    camera.replaceChildren();
    highlights.replaceChildren();
    for (const lane of [camera, highlights]) lane.classList.remove("is-edge-hovered");
    geometry = state ? buildGeometry(state, word => {
      probe.textContent = word.text;
      return Math.max(28, Math.ceil(probe.getBoundingClientRect().width));
    }) : null;
    probe.textContent = "";
    viewport.hidden = !geometry || !state?.words.length;
    if (!geometry) return;
    const hasEdges = callbacks.onHighlightEdge && state.highlights.some(item => item.edges);
    track.style.width = px(Math.max(24, geometry.width + (hasEdges ? 24 : 0)));
    for (const word of state.words) {
      const node = button("word", word.text);
      node.dataset.wordId = word.id;
      place(node, word.startSeconds, word.endSeconds);
      words.append(node);
      wordNodes.set(word.id, node);
    }
    for (const [kind, lane, items] of [["camera", camera, state.holds], ["highlight", highlights, state.highlights]]) {
      const packed = kind === "camera" ? cameraDisplayLane(items, state.use) : layoutLane(items, state.use);
      const count = Math.max(1, ...packed.map(item => item.row + 1));
      lane.style.height = px(count * 28 + (kind === "camera" && callbacks.onHoldEdge ? 24 : 0));
      lane.dataset.kind = kind;
      if (!packed.length) {
        lane.append(make("span", "empty", `No ${kind === "camera" ? "camera frames" : "highlights"}`));
      }
      for (const span of packed) {
        const { item, status, startSeconds, endSeconds, row } = span;
        const node = button("item", item.label ?? kindLabel(kind));
        node.dataset.itemId = item.id;
        node.dataset.trimStatus = status;
        node.title = (item.label ?? kindLabel(kind)) + (status === "active" ? "" :
          status === "inactive" ? " · Inactive" : " · Shortened by trim");
        node.classList.toggle("is-retained", kind === "highlight" && !!item.edges && status === "inactive");
        node.setAttribute("aria-label", node.title);
        if (startSeconds === endSeconds) node.classList.add("is-point");
        node.style.top = px(row * 28);
        place(node, startSeconds, endSeconds);
        lane.append(node);
        laneNodes.push({ node, kind, id: item.id });
        const supportsEdges = kind === "camera" ? callbacks.onHoldEdge && status !== "inactive"
          : callbacks.onHighlightEdge && item.edges;
        if (supportsEdges) {
          const a = timeToX(geometry, startSeconds), b = timeToX(geometry, endSeconds);
          const left = a === b ? a - 6 : a, right = a === b ? b + 6 : b;
          for (const edge of ["start", "end"]) {
            if (kind === "camera" && !span[edge + "Editable"]) continue;
            const x = edge === "start" ? left : right;
            const inward = Math.min(8, (right-left)/3);
            const handle = button("edge");
            handle.dataset.edge = edge;
            handle.dataset[kind === "camera" ? "holdId" : "highlightId"] = item.id;
            handle.style.left = px(edge === "start" ? x - 4 : x - inward);
            handle.style.width = px(inward + 4);
            handle.style.top = px(row * 28);
            const wordId = item.edges?.[edge + "WordId"];
            const word = state.words.find(w => w.id === wordId);
            handle.setAttribute("aria-label", kind === "camera" ? "Frame " + item.label + " " + edge + " edge"
              : (edge === "start" ? "Highlight start" : "Highlight fade-out start") +
              (word ? " · " + word.text + " (word " + (state.words.indexOf(word) + 1) + ")" : " · Through end"));
            handle.title = handle.getAttribute("aria-label");
            lane.append(handle);
            edgeNodes.push({ node: handle, lane, kind, id: item.id, edge, wordId, x,
              left, right, top: row * 28, fadeOut: item.edges?.fadeOutSeconds ?? .3,
              position: kind === "camera" ? nearestWordEdge(state.words, geometry,
                timeToX(geometry, item[edge + "Seconds"]), edge) : null });
          }
        }
      }
    }
    if (callbacks.onHoldEdge) {
      for (const pair of state.pairs) {
        const from = state.holds.find(h => h.id === pair.from), to = state.holds.find(h => h.id === pair.to);
        // The authored gap, not the visibility of either neighboring hold,
        // determines whether this directed connector intersects the trim.
        const start = Math.max(from.endSeconds, state.use.startSeconds);
        const end = Math.min(to.startSeconds, state.use.endSeconds);
        if (end < start || (end === start && (pair.canMove ||
            start <= state.use.startSeconds || start >= state.use.endSeconds))) continue;
        const type = pair.canMove ? pair.effective : "touching";
        const node = button("connector");
        const ns = "http://www.w3.org/2000/svg";
        const svg = doc.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 100 24");
        svg.setAttribute("preserveAspectRatio", "none");
        svg.setAttribute("aria-hidden", "true");
        const line = doc.createElementNS(ns, "path");
        line.setAttribute("d", { ease: "M 3 18 C 35 18 65 6 97 6", linear: "M 3 18 L 97 6",
          cut: "M 3 18 H 90 V 6 H 97", touching: "M 45 18 V 6 H 97" }[type]);
        line.setAttribute("vector-effect", "non-scaling-stroke");
        svg.append(line); node.append(svg);
        node.dataset.from = pair.from; node.dataset.to = pair.to; node.dataset.type = type;
        const status = transitionTrimStatus(from, to, state.use);
        node.dataset.trimStatus = status;
        node.setAttribute("aria-label", "Transition " + from.label + " to " + to.label + ": " +
          ({ ease: "Eased", linear: "Linear", cut: "Gap cut", touching: "Touching cut" })[type] +
          (status === "inactive" ? " · Inactive" : ""));
        const x = timeToX(geometry, start), width = timeToX(geometry, end) - x;
        const hitWidth = Math.max(24, width);
        node.style.left = px(Math.max(hitWidth / 2, Math.min(geometry.width - hitWidth / 2, x + width / 2)));
        node.style.width = px(hitWidth);
        node.style.top = px(parseFloat(camera.style.height) - 24);
        camera.append(node); pairNodes.push({ node, pair });
      }
    }
    place(before, state.footage.startSeconds, state.use.startSeconds);
    place(after, state.use.endSeconds, state.footage.endSeconds);
    place(inMark, state.use.startSeconds);
    place(outMark, state.use.endSeconds);
    place(headerBefore, state.footage.startSeconds, state.use.startSeconds);
    place(headerAfter, state.use.endSeconds, state.footage.endSeconds);
    place(headerIn, state.use.startSeconds);
    place(headerOut, state.use.endSeconds);
    refreshChoice();
    viewport.scrollLeft = left;
    viewport.scrollTop = top;
    if (focusedWord !== undefined) focus(wordNodes.get(focusedWord));
    if (focusedLane) focus(laneNodes.find(item => item.kind === focusedLane.kind && item.id === focusedLane.id)?.node);
    if (focusedEdge) {
      const next = edgeNodes.find(item => item.kind === focusedEdge.kind && item.id === focusedEdge.id && item.edge === focusedEdge.edge);
      focus(next?.node);
      if (next && next.x !== focusedEdge.x && !edgeDrag) revealX(next.x);
    }
    if (focusedPair) focus(pairNodes.find(item => item.pair.from === focusedPair.pair.from && item.pair.to === focusedPair.pair.to)?.node);
    // An Undo can remove the focused item. Its lane keeps the keyboard inside the editor.
    const lost = focusedLane ?? focusedEdge ?? focusedPair;
    if (lost && !surface.contains(doc.activeElement)) focus(lost.kind === "highlight" ? highlights : camera);
    if (focusedLane || focusedEdge) revealRow(state.selected);
    refreshMenu();
  }

  function renderClock() {
    const t = state ? clampSource(state.use, state.sourceTimeSeconds) : null;
    const display = state && timeDisplay(state.use, state.sourceTimeSeconds);
    elapsed.textContent = display ? `${display.elapsed} / ${display.duration} s` : "— / —";
    const clockLabel = state?.clock === "narration" ? "Program" : "Source";
    scrub.setAttribute("aria-label", clockLabel + " time");
    source.textContent = display ? `${clockLabel} ${display.source} s` : clockLabel + " unavailable";
    status.textContent = !state ? callbacks.unavailableText ?? "Timeline data unavailable" : !state.words.length ? "Word timing unavailable"
      : !state.clockAvailable ? "Playback unavailable" : "";
    status.hidden = !status.textContent;
    const playable = canPlay();
    play.disabled = !playable;
    play.textContent = state?.playing ? "Pause" : "Play";
    scrub.setAttribute("aria-disabled", String(!canSeek()));
    scrub.tabIndex = canSeek() ? 0 : -1;
    if (state && t !== null) {
      scrub.setAttribute("aria-valuemin", String(state.use.startSeconds));
      scrub.setAttribute("aria-valuemax", String(state.use.endSeconds));
      scrub.setAttribute("aria-valuenow", String(t));
      scrub.setAttribute("aria-valuetext", `${clockLabel} ${display.source} seconds`);
    } else {
      for (const attr of ["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"]) scrub.removeAttribute(attr);
    }
    playhead.hidden = t === null || !geometry;
    headerPlayhead.hidden = playhead.hidden;
    if (!playhead.hidden) { place(playhead, t); place(headerPlayhead, t); }
    const id = t !== null && state ? wordAt(state.words, t, state.use)?.id ?? null : null;
    if (id !== current) {
      wordNodes.get(current)?.removeAttribute("aria-current");
      wordNodes.get(id)?.setAttribute("aria-current", "true");
      current = id;
    }
    for (const { node, kind, id: itemId } of laneNodes) {
      node.setAttribute("aria-disabled", String(!state?.editable));
      node.setAttribute("aria-pressed", String(state?.selected?.kind === kind && state.selected.id === itemId));
    }
    // While saving, stay focusable so keyboard undo remains inside the editor.
    for (const { node, pair } of pairNodes) {
      node.setAttribute("aria-disabled", String(!state?.editable));
      node.setAttribute("aria-pressed", String(state?.selected?.kind === "transition" &&
        state.selected.from === pair.from && state.selected.to === pair.to));
    }
    for (const { node, id, kind } of edgeNodes) {
      const selected = state?.selected?.kind === kind && state.selected.id === id;
      node.tabIndex = state?.editable && selected ? 0 : -1;
      node.setAttribute("aria-disabled", String(!state?.editable));
      node.classList.toggle("is-selected", selected);
    }
  }

  function update(nextState, mounting = false) {
    if (disposed) return;
    const old = state;
    state = validateTimelineState(nextState);
    if (edgeDrag && (!state?.editable || state.selected?.kind !== edgeDrag.kind ||
        state.selected.id !== edgeDrag.id || !(edgeDrag.kind === "camera" ? state.holds : state.highlights).some(h => h.id === edgeDrag.id) ||
        JSON.stringify([old?.footage, old?.use, old?.words]) !== JSON.stringify([state.footage, state.use, state.words]))) {
      finishEdge("cancel");
    }
    const key = state ? JSON.stringify([state.footage, state.use, state.words, state.holds, state.highlights,
      state.pairs, state.selected]) : null;
    const rebuild = mounting || key !== structure;
    const selectionChanged = JSON.stringify(old?.selected ?? null) !== JSON.stringify(state?.selected ?? null);
    structure = key;
    showFramings(state && nextState.framings || null);
    if (!bar.hidden && !anyAdd("camera")) {
      if (bar.contains(doc.activeElement)) focus(addButtons.camera);
      bar.hidden = true;
    }
    if (mode !== null && !anyAdd(mode)) clearMode(choice.contains(doc.activeElement));
    if (rebuild) renderLayout();
    if (rebuild || old?.editable !== state?.editable || old?.clockAvailable !== state?.clockAvailable) {
      refreshChoice();
      refreshMenu();
    }
    renderClock();
    restoreEdgeFocus();
    if (selectionChanged) revealRow(state?.selected);
    if (state && (mounting || (state.playing && (old?.sourceTimeSeconds !== state.sourceTimeSeconds || rebuild)))) {
      reveal(clampSource(state.use, state.sourceTimeSeconds));
    }
    if (!mounting) {
      const result = endStopTransition(latched, state);
      latched = result.latched;
      if (result.pause) callbacks.onPause();
    }
  }

  listen(play, "click", togglePlay);
  for (const kind of kinds) {
    listen(addButtons[kind], "click", () => {
      if (disposed || !anyAdd(kind)) return;
      closeMenu();
      if (kind === "camera" && framings && mode !== kind) {
        const open = bar.hidden;
        clearMode();
        bar.hidden = !open;
        if (!open) return;
        const b = addButtons.camera.getBoundingClientRect(), s = surface.getBoundingClientRect();
        bar.style.left = px(Math.max(0, Math.min(b.left - s.left, surface.clientWidth - bar.offsetWidth)));
        bar.style.top = px(b.top - s.top - bar.offsetHeight - 4);
        focus(barPresets.nodes.find(node => !node.disabled));
        return;
      }
      const next = mode === kind ? null : kind;
      clearMode();
      mode = next;
      refreshChoice();
    });
    listen(menuButtons[kind], "click", () => {
      if (menuWord !== null) add(menuWord, kind);
    });
  }
  listen(cancel, "click", () => clearMode(true));
  listen(words, "click", event => {
    const node = event.target.closest("button[data-word-id]");
    if (node && words.contains(node) && !node.disabled) activateWord(node.dataset.wordId);
  });
  for (const [kind, lane] of [["camera", camera], ["highlight", highlights]]) {
    listen(lane, "click", event => {
      if (consumedClick === lane && event.detail > 0) { consumedClick = null; return; }
      const node = event.target.closest("button[data-item-id]");
      const items = kind === "camera" ? state?.holds : state?.highlights;
      if (node && lane.contains(node) && state?.editable &&
          items.some(item => item.id === node.dataset.itemId)) {
        closeMenu();
        clearMode();
        callbacks.onSelect({ kind, id: node.dataset.itemId });
      }
    });
  }

  function restoreEdgeFocus() {
    if (!edgeFocus) return;
    const g = edgeFocus;
    if (doc.activeElement !== g.lane || state?.selected?.kind !== g.kind || state.selected.id !== g.id) {
      edgeFocus = null; return;
    }
    if (!state.editable) return;
    edgeFocus = null;
    focus(edgeNodes.find(e => e.kind === g.kind && e.id === g.id && e.edge === g.edge)?.node);
  }
  function selectedEdge(entry) {
    return state?.editable && state.selected?.kind === entry?.kind && state.selected.id === entry.id;
  }
  function notifyEdge(g, phase, target) {
    if (g.kind === "camera") callbacks.onHoldEdge?.({ phase, id: g.id, edge: g.edge,
      pointerId: g.pointerId, position: target });
    else callbacks.onHighlightEdge?.({ phase, id: g.id, edge: g.edge,
      pointerId: g.pointerId, wordId: target });
  }
  function originalTarget(g) { return g.kind === "camera" ? g.position : g.wordId; }
  function dragTarget(g) {
    const pointerX = g.clientX - track.getBoundingClientRect().left;
    if (Math.abs(pointerX - g.originX) <= 2) return originalTarget(g);
    const x = pointerX + g.offset;
    if (g.kind === "camera") return nearestWordEdge(state?.words ?? [], geometry, x, g.edge) ?? g.position;
    const target = highlightSupportTarget(state, geometry, g.edge, x, g.fadeOut);
    return target ? target.wordId : g.wordId;
  }
  function finishEdge(phase, event) {
    const g = edgeDrag;
    if (!g) return;
    if (event) g.clientX = event.clientX;
    const target = phase === "cancel" ? originalTarget(g) : dragTarget(g);
    if (phase === "move") { notifyEdge(g, phase, target); return; }
    edgeDrag = null;
    if (g.lane.hasPointerCapture(g.pointerId)) g.lane.releasePointerCapture(g.pointerId);
    edgeFocus = g;
    notifyEdge(g, phase, target);
    restoreEdgeFocus();
  }
  function hitEdge(lane, event) {
    const rect = lane.getBoundingClientRect();
    return blockEdgeHit(edgeNodes.filter(e => e.lane === lane), event.clientX - rect.left,
      event.clientY - rect.top, state?.selected?.kind === lane.dataset.kind ? state.selected.id : undefined);
  }
  for (const lane of [camera, highlights]) {
    listen(lane, "pointerdown", event => {
      consumedClick = null;
      if (!state?.editable || edgeDrag || drag !== null || event.button !== 0) return;
      const entry = hitEdge(lane, event);
      if (!entry) return;
      event.preventDefault();
      closeMenu(); clearMode();
      const originX = event.clientX - track.getBoundingClientRect().left;
      // Selecting can synchronously replace all child nodes. The stable lane
      // and semantic target survive; only start if the new snapshot allows it.
      callbacks.onSelect({ kind: entry.kind, id: entry.id });
      if (disposed || !selectedEdge(entry) ||
          !edgeNodes.some(e => e.kind === entry.kind && e.id === entry.id && e.edge === entry.edge)) return;
      focus(lane);
      consumedClick = lane;
      edgeDrag = { ...entry, pointerId: event.pointerId, clientX: event.clientX,
        originX, offset: entry.x - originX };
      lane.setPointerCapture(event.pointerId);
      notifyEdge(edgeDrag, "start", originalTarget(edgeDrag));
    });
    listen(lane, "pointermove", event => {
      if (edgeDrag?.pointerId === event.pointerId && edgeDrag.lane === lane) {
        const r = viewport.getBoundingClientRect();
        if (event.clientX > r.right - 16) viewport.scrollLeft += 20;
        else if (event.clientX < r.left + 16) viewport.scrollLeft -= 20;
        finishEdge("move", event);
      } else {
        const hit = state?.editable && hitEdge(lane, event);
        for (const entry of edgeNodes.filter(e => e.lane === lane))
          entry.node.classList.toggle("is-hovered", entry === hit);
        lane.classList.toggle("is-edge-hovered", !!hit);
      }
    });
    listen(lane, "pointerleave", () => {
      lane.classList.remove("is-edge-hovered");
      for (const entry of edgeNodes.filter(e => e.lane === lane)) entry.node.classList.remove("is-hovered");
    });
    listen(lane, "pointerup", event => {
      if (edgeDrag?.pointerId === event.pointerId && edgeDrag.lane === lane) finishEdge("end", event);
    });
    for (const type of ["pointercancel", "lostpointercapture"]) listen(lane, type, event => {
      if (edgeDrag?.pointerId === event.pointerId && edgeDrag.lane === lane) finishEdge("cancel");
    });
  }

  listen(camera, "click", event => {
    const node = event.target.closest("button[data-from][data-to]");
    if (!node || !camera.contains(node) || !state?.editable ||
        !state.pairs.some(p => p.from === node.dataset.from && p.to === node.dataset.to)) return;
    closeMenu(); clearMode();
    callbacks.onSelect({ kind: "transition", from: node.dataset.from, to: node.dataset.to });
  });
  function seekPointer(event, pauseFirst) {
    seek(() => xToTime(geometry, event.clientX - track.getBoundingClientRect().left), pauseFirst);
  }
  listen(scrub, "pointerdown", event => {
    if (!canSeek() || event.button !== 0 || drag !== null || edgeDrag) return;
    closeMenu();
    focus(scrub);
    drag = event.pointerId;
    scrub.setPointerCapture(event.pointerId);
    seekPointer(event, true);
  });
  listen(scrub, "pointermove", event => {
    if (drag === event.pointerId) seekPointer(event, false);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    listen(scrub, type, event => { if (drag === event.pointerId) drag = null; });
  }
  listen(viewport, "scroll", () => { positionMenu(); if (edgeDrag) finishEdge("move"); });
  listen(viewport, "focusin", event => {
    const lane = laneNodes.find(item => item.node === event.target);
    const edge = edgeNodes.find(item => item.node === event.target);
    if (lane) revealRow(lane);
    else if (edge) revealRow(edge);
  });
  listen(doc, "pointerdown", event => {
    if (menuWord !== null && !menu.contains(event.target) && !words.contains(event.target)) closeMenu();
    if (!bar.hidden && !bar.contains(event.target) && !addButtons.camera.contains(event.target)) bar.hidden = true;
  });
  listen(win, "blur", () => { if (edgeDrag) finishEdge("cancel"); });
  listen(surface, "keydown", event => {
    if (event.key === "Escape" && edgeDrag) {
      event.preventDefault(); event.stopPropagation(); finishEdge("cancel"); return;
    }
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
    const focusedEdge = edgeNodes.find(item => item.node === event.target);
    if (focusedEdge && !edgeDrag && selectedEdge(focusedEdge) &&
        (["ArrowLeft", "ArrowRight"].includes(event.key) ||
          (focusedEdge.kind === "highlight" && ["Home", "End"].includes(event.key)))) {
      event.preventDefault(); event.stopPropagation();
      const count = state.words.length;
      const index = focusedEdge.kind === "camera" ? focusedEdge.position
        : focusedEdge.wordId === null ? count : state.words.findIndex(w => w.id === focusedEdge.wordId);
      if (index === null || index < 0) return;
      const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1
        : index + (event.key === "ArrowLeft" ? -1 : 1);
      const max = focusedEdge.kind === "highlight" && focusedEdge.edge === "end" ? count : count - 1;
      const position = Math.max(0, Math.min(max, next));
      const target = focusedEdge.kind === "camera" ? position : position === count ? null : state.words[position].id;
      const sample = { ...focusedEdge, pointerId: -1 };
      notifyEdge(sample, "start", originalTarget(sample));
      focus(sample.lane); edgeFocus = sample;
      notifyEdge(sample, "end", target);
      restoreEdgeFocus();
      return;
    }
    if (event.key === "Escape" && !bar.hidden) {
      event.preventDefault(); event.stopPropagation();
      bar.hidden = true;
      focus(addButtons.camera);
      return;
    }
    if (event.key === "Escape" && (menuWord !== null || mode !== null)) {
      event.preventDefault();
      event.stopPropagation();
      if (menuWord !== null) closeMenu(true);
      else clearMode(true);
      return;
    }
    if (menu.contains(event.target) || bar.contains(event.target)) return;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && canPlay()) {
      event.preventDefault();
      event.stopPropagation();
      step(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.target === scrub && (event.key === "Home" || event.key === "End") && canSeek()) {
      event.preventDefault();
      seek(model => event.key === "Home" ? model.use.startSeconds : model.use.endSeconds);
    } else if (event.key === " " && !event.target.closest("button") && canPlay()) {
      event.preventDefault();
      event.stopPropagation();
      togglePlay();
    }
  });

  const remeasure = () => {
    if (disposed || !state) return;
    renderLayout();
    renderClock();
    if (state.playing) reveal(clampSource(state.use, state.sourceTimeSeconds));
  };
  let measuredWidth = -1;
  const observer = win.ResizeObserver ? new win.ResizeObserver(() => {
    if (disposed) return;
    const width = viewport.clientWidth;
    if (width > 0 && width !== measuredWidth) {
      measuredWidth = width;
      remeasure();
    } else positionMenu();
  }) : null;
  observer?.observe(viewport);
  doc.fonts?.addEventListener("loadingdone", remeasure, { signal: abort.signal });
  update(initialState, true);
  measuredWidth = viewport.clientWidth;

  return {
    update(nextState) { update(nextState); },
    dispose() {
      if (disposed) return;
      if (edgeDrag) finishEdge("cancel");
      disposed = true;
      abort.abort();
      observer?.disconnect();
      surface.remove();
    },
  };
}
