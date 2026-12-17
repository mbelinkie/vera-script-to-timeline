import {
  buildGeometry, clampSource, edgePosition, edgeTarget, endStopTransition, layoutLane, playbackRange, stepWord,
  timeDisplay, timeToX, validateTimelineState, wordAction, wordAt, wordSeek, xToTime,
} from "./youtube-timeline-model.js";

const prefix = "youtube-timeline";
const px = value => `${value}px`;
const kinds = ["camera", "highlight"];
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
  const previous = button("control", "Previous word");
  const play = button("control", "Play");
  const next = button("control", "Next word");
  const time = make("div", "time");
  const elapsed = make("div", "elapsed");
  const source = make("div", "source");
  time.append(elapsed, source);
  const addButtons = Object.fromEntries(kinds.map(kind => [kind, button("control", `Add ${kindLabel(kind)}`)]));
  toolbar.append(previous, play, next, time, addButtons.camera, addButtons.highlight);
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
  const highlights = make("div", "lane");
  highlights.setAttribute("aria-label", "Highlight lane");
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
  menu.append(menuButtons.camera, menuButtons.highlight, menuReason);
  menu.hidden = true;
  const probe = make("span", "probe");
  probe.setAttribute("aria-hidden", "true");
  surface.append(toolbar, choice, status, viewport, menu, probe);
  root.append(surface);

  let disposed = false, state = null, geometry = null, structure = null;
  let mode = null, menuWord = null, current = null, latched = false;
  let wordNodes = new Map(), laneNodes = [], edgeNodes = [], drag = null, edgeDrag = null;

  const canSeek = () => !!(state?.clockAvailable && state.words.length && geometry);
  const canPlay = () => !!(canSeek() && playbackRange(state, state.sourceTimeSeconds));
  const canAdd = (id, kind) => wordAction(state, id, kind, state?.editable);
  const anyAdd = kind => !!state?.editable && state.words.some(word => canAdd(word.id, kind));
  const focus = element => {
    if (element?.isConnected && !element.disabled && !element.hidden) element.focus({ preventScroll: true });
  };

  function closeMenu(restore = false) {
    const old = menuWord;
    menuWord = null;
    menu.hidden = true;
    if (restore && old !== null) focus(wordNodes.get(old));
  }

  function refreshChoice() {
    for (const kind of kinds) {
      addButtons[kind].disabled = !anyAdd(kind);
      addButtons[kind].setAttribute("aria-pressed", String(mode === kind));
    }
    choice.hidden = mode === null;
    guidance.textContent = mode === null ? "" : `Choose a word for the ${kindLabel(mode)}.`;
    for (const [id, node] of wordNodes) {
      const eligible = mode !== null && canAdd(id, mode);
      const excluded = wordSeek(state, id) === null;
      node.classList.toggle("is-eligible", eligible);
      node.classList.toggle("is-excluded", excluded);
      node.disabled = excluded || (mode !== null ? !eligible : !canSeek() && !kinds.some(kind => canAdd(id, kind)));
    }
  }

  function clearMode(restore = false) {
    const old = mode;
    mode = null;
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
    menu.style.top = px(r.bottom - s.top);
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
    menuReason.textContent = menuButtons.camera.title || menuButtons.highlight.title;
    menuReason.hidden = !menuReason.textContent;
    positionMenu();
    if (!menu.hidden && hadFocus && (!menu.contains(doc.activeElement) || doc.activeElement.disabled)) {
      focus(kinds.map(kind => menuButtons[kind]).find(control => !control.disabled) ?? wordNodes.get(menuWord));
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

  function add(id, kind) {
    if (disposed || !canAdd(id, kind)) return;
    const fromChoice = mode !== null;
    closeMenu(!fromChoice);
    clearMode(fromChoice);
    callbacks.onAdd({ kind, wordId: id });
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
    if (!menu.hidden) focus(kinds.map(kind => menuButtons[kind]).find(control => !control.disabled) ?? wordNodes.get(id));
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

  function cancelEdge() {
    const g = edgeDrag;
    edgeDrag = null;
    if (!g) return;
    g.node.style.left = px(g.origin);
    if (g.node.hasPointerCapture(g.pointerId)) g.node.releasePointerCapture(g.pointerId);
  }
  function revealRow(selection) {
    const row = laneNodes.find(item => item.kind === selection?.kind && item.id === selection.id)?.node;
    if (!row) return;
    const bounds = row.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    const top = pinned.getBoundingClientRect().bottom;
    const bottom = view.top + viewport.clientHeight;
    if (bounds.top < top) viewport.scrollTop -= top - bounds.top;
    else if (bounds.bottom > bottom) viewport.scrollTop += bounds.bottom - bottom;
  }

  function renderLayout() {
    cancelEdge();
    const active = doc.activeElement;
    const focusedWord = [...wordNodes].find(([, node]) => node === active)?.[0];
    const focusedLane = laneNodes.find(({ node }) => node === active);
    const focusedEdge = edgeNodes.find(({ node }) => node === active);
    const left = viewport.scrollLeft, top = viewport.scrollTop;
    wordNodes = new Map();
    laneNodes = [];
    edgeNodes = [];
    current = null;
    words.replaceChildren();
    camera.replaceChildren();
    highlights.replaceChildren();
    geometry = state ? buildGeometry(state, word => {
      probe.textContent = word.text;
      return Math.max(28, Math.ceil(probe.getBoundingClientRect().width));
    }) : null;
    probe.textContent = "";
    viewport.hidden = !geometry || !state?.words.length;
    if (!geometry) return;
    const hasEdges = callbacks.onHighlightEdge && state.highlights.some(item => item.edges);
    track.style.width = px(geometry.width + (hasEdges ? 24 : 0));
    for (const word of state.words) {
      const node = button("word", word.text);
      node.dataset.wordId = word.id;
      place(node, word.startSeconds, word.endSeconds);
      words.append(node);
      wordNodes.set(word.id, node);
    }
    for (const [kind, lane, items] of [["camera", camera, state.holds], ["highlight", highlights, state.highlights]]) {
      const packed = layoutLane(items, state.use, kind === "highlight" && !!callbacks.onHighlightEdge);
      const count = Math.max(1, ...packed.map(item => item.row + 1));
      lane.style.height = px(count * 28);
      lane.dataset.kind = kind;
      if (!packed.length) {
        lane.append(make("span", "empty", `No ${kind === "camera" ? "camera frames" : "highlights"} in use range`));
      }
      for (const { item, startSeconds, endSeconds, row, retained } of packed) {
        const node = button("item", item.label ?? kindLabel(kind));
        node.dataset.itemId = item.id;
        node.title = (item.label ?? kindLabel(kind)) + (retained ? " · Outside use range" : "");
        node.classList.toggle("is-retained", !!retained);
        node.setAttribute("aria-label", node.title);
        node.style.top = px(row * 28);
        place(node, startSeconds, endSeconds);
        lane.append(node);
        laneNodes.push({ node, kind, id: item.id });
        if (kind === "highlight" && item.edges && callbacks.onHighlightEdge) {
          for (const edge of ["start", "end"]) {
            const wordId = item.edges[edge + "WordId"];
            const x = edgePosition(state, geometry, wordId);
            if (x === null) continue;
            const handle = button("edge", edge === "start" ? "‹" : "›");
            handle.dataset.edge = edge;
            handle.dataset.highlightId = item.id;
            handle.style.left = px(x);
            handle.style.top = px(row * 28 + (edge === "start" ? 0 : 13));
            const word = state.words.find(w => w.id === wordId);
            handle.setAttribute("aria-label", (edge === "start" ? "Highlight start" : "Highlight fade-out start") +
              (word ? " · " + word.text + " (word " + (state.words.indexOf(word) + 1) + ")" : " · Through end"));
            handle.title = handle.getAttribute("aria-label");
            handle.hidden = state.selected?.kind !== "highlight" || state.selected.id !== item.id;
            lane.append(handle);
            edgeNodes.push({ node: handle, id: item.id, edge, wordId, x });
          }
        }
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
      const next = edgeNodes.find(item => item.id === focusedEdge.id && item.edge === focusedEdge.edge);
      focus(next?.node);
      if (next && !next.node.hidden && next.x !== focusedEdge.x) revealX(next.x);
    }
    if (focusedLane || focusedEdge) revealRow(state.selected);
    refreshMenu();
  }

  function renderClock() {
    const t = state ? clampSource(state.use, state.sourceTimeSeconds) : null;
    const display = state && timeDisplay(state.use, state.sourceTimeSeconds);
    elapsed.textContent = display ? `${display.elapsed} / ${display.duration} s` : "— / —";
    source.textContent = display ? `Source ${display.source} s` : "Source unavailable";
    status.textContent = !state ? "Timeline data unavailable" : !state.words.length ? "Word timing unavailable"
      : !state.clockAvailable ? "Playback unavailable" : "";
    status.hidden = !status.textContent;
    const playable = canPlay();
    play.disabled = !playable;
    previous.disabled = next.disabled = !playable;
    play.textContent = state?.playing ? "Pause" : "Play";
    scrub.setAttribute("aria-disabled", String(!canSeek()));
    scrub.tabIndex = canSeek() ? 0 : -1;
    if (state && t !== null) {
      scrub.setAttribute("aria-valuemin", String(state.use.startSeconds));
      scrub.setAttribute("aria-valuemax", String(state.use.endSeconds));
      scrub.setAttribute("aria-valuenow", String(t));
      scrub.setAttribute("aria-valuetext", `Source ${display.source} seconds`);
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
    for (const { node, id } of edgeNodes) {
      node.hidden = state?.selected?.kind !== "highlight" || state.selected.id !== id;
      node.setAttribute("aria-disabled", String(!state?.editable));
    }
  }

  function update(nextState, mounting = false) {
    if (disposed) return;
    const old = state;
    state = validateTimelineState(nextState);
    const key = state ? JSON.stringify([state.footage, state.use, state.words, state.holds, state.highlights]) : null;
    const rebuild = mounting || key !== structure;
    const selectionChanged = old?.selected?.kind !== state?.selected?.kind || old?.selected?.id !== state?.selected?.id;
    if (rebuild || selectionChanged || !state?.editable) cancelEdge();
    structure = key;
    if (mode !== null && !anyAdd(mode)) mode = null;
    if (rebuild) renderLayout();
    if (rebuild || old?.editable !== state?.editable || old?.clockAvailable !== state?.clockAvailable) {
      refreshChoice();
      refreshMenu();
    }
    renderClock();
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

  listen(previous, "click", () => step(-1));
  listen(next, "click", () => step(1));
  listen(play, "click", togglePlay);
  for (const kind of kinds) {
    listen(addButtons[kind], "click", () => {
      if (disposed || !anyAdd(kind)) return;
      closeMenu();
      mode = mode === kind ? null : kind;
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
      const node = event.target.closest("button[data-item-id]");
      const items = kind === "camera" ? state?.holds : state?.highlights;
      if (node && lane.contains(node) && state?.editable &&
          items.some(item => item.id === node.dataset.itemId && ((kind === "highlight" && item.edges && callbacks.onHighlightEdge) ||
            (item.startSeconds < state.use.endSeconds && item.endSeconds > state.use.startSeconds)))) {
        closeMenu();
        clearMode();
        callbacks.onSelect({ kind, id: node.dataset.itemId });
      }
    });
  }

  function selectedEdge(node) {
    return state?.editable && state.selected?.kind === "highlight" &&
      edgeNodes.find(entry => entry.node === node && entry.id === state.selected.id);
  }
  function emitEdge(entry, target) {
    if (target && selectedEdge(entry.node) && target.wordId !== entry.wordId)
      callbacks.onHighlightEdge({ id: entry.id, edge: entry.edge, wordId: target.wordId });
  }
  const pointerTarget = (event, g) => edgeTarget(state, geometry, g.edge,
    event.clientX - track.getBoundingClientRect().left - g.offset);
  listen(highlights, "pointerdown", event => {
    const entry = selectedEdge(event.target.closest("button[data-edge]"));
    if (!entry || edgeDrag || drag !== null || event.button !== 0) return;
    event.preventDefault();
    closeMenu(); clearMode();
    focus(entry.node);
    edgeDrag = { ...entry, pointerId: event.pointerId, origin: entry.x,
      startClientX: event.clientX, startScrollLeft: viewport.scrollLeft,
      offset: event.clientX - track.getBoundingClientRect().left - entry.x };
    entry.node.setPointerCapture(event.pointerId);
  });
  listen(highlights, "pointermove", event => {
    const g = edgeDrag;
    if (!g || event.pointerId !== g.pointerId) return;
    if (!selectedEdge(g.node)) { cancelEdge(); return; }
    const r = viewport.getBoundingClientRect();
    if (event.clientX > r.right - 16) viewport.scrollLeft += 20;
    else if (event.clientX < r.left + 16) viewport.scrollLeft -= 20;
    const target = pointerTarget(event, g);
    const x = target && edgePosition(state, geometry, target.wordId);
    if (x !== null && x !== undefined) g.node.style.left = px(x);
  });
  listen(highlights, "pointerup", event => {
    const g = edgeDrag;
    if (!g || g.pointerId !== event.pointerId) return;
    const moved = Math.abs(event.clientX - g.startClientX + viewport.scrollLeft - g.startScrollLeft) > 2;
    const target = moved && pointerTarget(event, g);
    cancelEdge();
    emitEdge(g, target);
  });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    listen(highlights, type, event => { if (edgeDrag?.pointerId === event.pointerId) cancelEdge(); });
  }
  listen(highlights, "keydown", event => {
    const entry = selectedEdge(event.target.closest("button[data-edge]"));
    if (!entry || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const count = state.words.length;
    const index = entry.wordId === null ? count : state.words.findIndex(w => w.id === entry.wordId);
    const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1
      : index + (event.key === "ArrowLeft" ? -1 : 1);
    const target = Math.max(0, Math.min(entry.edge === "end" ? count : count - 1, next));
    emitEdge(entry, { wordId: target === count ? null : state.words[target].id });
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
  listen(viewport, "scroll", positionMenu);
  listen(viewport, "focusin", event => {
    const lane = laneNodes.find(item => item.node === event.target);
    const edge = edgeNodes.find(item => item.node === event.target);
    if (lane) revealRow(lane);
    else if (edge) revealRow({ kind: "highlight", id: edge.id });
  });
  listen(doc, "pointerdown", event => {
    if (menuWord !== null && !menu.contains(event.target) && !words.contains(event.target)) closeMenu();
  });
  listen(surface, "keydown", event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
    if (event.key === "Escape" && edgeDrag) {
      event.preventDefault(); event.stopPropagation(); cancelEdge(); return;
    }
    if (event.key === "Escape" && (menuWord !== null || mode !== null)) {
      event.preventDefault();
      event.stopPropagation();
      if (menuWord !== null) closeMenu(true);
      else clearMode(true);
      return;
    }
    if (menu.contains(event.target)) return;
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
      disposed = true;
      cancelEdge();
      abort.abort();
      observer?.disconnect();
      surface.remove();
    },
  };
}
