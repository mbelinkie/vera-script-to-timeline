import {
  buildGeometry, clampSource, endStopTransition, layoutLane, nearestWordEdge, playbackRange, stepWord,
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
  const words = make("div", "words");
  words.setAttribute("aria-label", "Words");
  const camera = make("div", "lane");
  camera.setAttribute("aria-label", "Camera lane");
  camera.tabIndex = -1;
  const highlights = make("div", "lane");
  highlights.setAttribute("aria-label", "Highlight lane");
  const before = make("div", "excluded");
  const after = make("div", "excluded");
  const playhead = make("div", "playhead");
  playhead.setAttribute("aria-hidden", "true");
  const inMark = make("div", "trim", "In");
  const outMark = make("div", "trim", "Out");
  outMark.classList.add("is-out");
  track.append(before, after, scrub, words,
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
  let wordNodes = new Map(), laneNodes = [], drag = null, edgeDrag = null;
  let edgeNodes = [], pairNodes = [], pendingFocus = null;

  const canSeek = () => !!(state?.clockAvailable && state.words.length && geometry);
  const canPlay = () => !!(canSeek() && playbackRange(state, state.sourceTimeSeconds));
  const canAdd = (id, kind) => wordAction(state, id, kind, state?.editable);
  const anyAdd = kind => !!state?.editable && state.words.some(word => canAdd(word.id, kind));
  const focus = element => {
    if (element?.isConnected && !element.disabled) element.focus({ preventScroll: true });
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

  function reveal(sourceSeconds) {
    const x = timeToX(geometry, sourceSeconds);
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

  function renderLayout() {
    const active = doc.activeElement;
    const focusedWord = [...wordNodes].find(([, node]) => node === active)?.[0];
    const focusedLane = laneNodes.find(({ node }) => node === active);
    const focusedEdge = edgeNodes.find(({ node }) => node === active);
    const focusedPair = pairNodes.find(({ node }) => node === active);
    const left = viewport.scrollLeft;
    wordNodes = new Map();
    laneNodes = []; edgeNodes = []; pairNodes = [];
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
    track.style.width = px(geometry.width);
    for (const word of state.words) {
      const node = button("word", word.text);
      node.dataset.wordId = word.id;
      place(node, word.startSeconds, word.endSeconds);
      words.append(node);
      wordNodes.set(word.id, node);
    }
    for (const [kind, lane, items] of [["camera", camera, state.holds], ["highlight", highlights, state.highlights]]) {
      const packed = layoutLane(items, state.use);
      const count = Math.max(1, ...packed.map(item => item.row + 1));
      lane.style.height = px(count * 28);
      lane.dataset.kind = kind;
      if (!packed.length) {
        lane.append(make("span", "empty", `No ${kind === "camera" ? "camera frames" : "highlights"} in use range`));
      }
      for (const { item, startSeconds, endSeconds, row } of packed) {
        const node = button("item", item.label ?? kindLabel(kind));
        node.dataset.itemId = item.id;
        node.title = item.label ?? kindLabel(kind);
        node.setAttribute("aria-label", node.title);
        node.style.top = px(row * 28);
        place(node, startSeconds, endSeconds);
        lane.append(node);
        laneNodes.push({ node, kind, id: item.id });
      }
    }
    if (callbacks.onHoldEdge) {
      camera.style.height = px(100);
      const selectedHold = state.selected?.kind === "camera" && state.holds.find(h => h.id === state.selected.id);
      if (selectedHold && (edgeDrag || (selectedHold.startSeconds < state.use.endSeconds && selectedHold.endSeconds > state.use.startSeconds))) {
        for (const edge of ["start", "end"]) {
          const node = button("edge", edge === "start" ? "◀" : "▶");
          node.dataset.edge = edge; node.dataset.holdId = selectedHold.id;
          node.setAttribute("aria-label", "Frame " + selectedHold.label + " " + edge + " edge");
          node.title = "Drag to snap to source words, or adjust timing in the inspector";
          const position = selectedHold[edge + "Seconds"];
          const x = timeToX(geometry, clampSource(state.use, position));
          node.style.left = px(Math.max(12, Math.min(geometry.width - 12, x)));
          node.style.top = px(edge === "start" ? 28 : 52);
          camera.append(node);
          edgeNodes.push({ node, id: selectedHold.id, edge });
        }
      }
      for (const pair of state.pairs) {
        const from = state.holds.find(h => h.id === pair.from), to = state.holds.find(h => h.id === pair.to);
        if (from.endSeconds <= state.use.startSeconds || to.startSeconds >= state.use.endSeconds) continue;
        const start = Math.max(from.endSeconds, state.use.startSeconds);
        const end = Math.min(to.startSeconds, state.use.endSeconds);
        if (end < start) continue;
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
        node.setAttribute("aria-label", "Transition " + from.label + " to " + to.label + ": " +
          ({ ease: "Eased", linear: "Linear", cut: "Gap cut", touching: "Touching cut" })[type]);
        const x = timeToX(geometry, start), width = timeToX(geometry, end) - x;
        const hitWidth = Math.max(24, width);
        node.style.left = px(Math.max(hitWidth / 2, Math.min(geometry.width - hitWidth / 2, x + width / 2)));
        node.style.width = px(hitWidth);
        camera.append(node); pairNodes.push({ node, pair });
      }
    }
    place(before, state.footage.startSeconds, state.use.startSeconds);
    place(after, state.use.endSeconds, state.footage.endSeconds);
    place(inMark, state.use.startSeconds);
    place(outMark, state.use.endSeconds);
    refreshChoice();
    viewport.scrollLeft = left;
    if (focusedWord !== undefined) focus(wordNodes.get(focusedWord));
    if (focusedLane) focus(laneNodes.find(item => item.kind === focusedLane.kind && item.id === focusedLane.id)?.node);
    if (focusedEdge) focus(edgeNodes.find(item => item.id === focusedEdge.id && item.edge === focusedEdge.edge)?.node);
    if (focusedPair) focus(pairNodes.find(item => item.pair.from === focusedPair.pair.from && item.pair.to === focusedPair.pair.to)?.node);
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
    if (!playhead.hidden) place(playhead, t);
    const id = t !== null && state ? wordAt(state.words, t, state.use)?.id ?? null : null;
    if (id !== current) {
      wordNodes.get(current)?.removeAttribute("aria-current");
      wordNodes.get(id)?.setAttribute("aria-current", "true");
      current = id;
    }
    for (const { node } of edgeNodes) node.disabled = !state?.editable;
    for (const { node, pair } of pairNodes) {
      node.disabled = !state?.editable;
      node.setAttribute("aria-pressed", String(state?.selected?.kind === "transition" &&
        state.selected.from === pair.from && state.selected.to === pair.to));
    }
    for (const { node, kind, id: itemId } of laneNodes) {
      node.disabled = !state?.editable;
      node.setAttribute("aria-pressed", String(state?.selected?.kind === kind && state.selected.id === itemId));
    }
  }

  function update(nextState, mounting = false) {
    if (disposed) return;
    const old = state;
    const active = doc.activeElement;
    state = validateTimelineState(nextState);
    if (old?.editable && !state?.editable) {
      const edge = edgeNodes.find(item => item.node === active);
      const pair = pairNodes.find(item => item.node === active);
      const lane = laneNodes.find(item => item.node === active);
      pendingFocus = edge ? { kind: "edge", id: edge.id, edge: edge.edge } :
        pair ? { kind: "transition", from: pair.pair.from, to: pair.pair.to } :
        lane ? { kind: lane.kind, id: lane.id } : null;
      if (pendingFocus) focus(camera);
    }
    if (edgeDrag && (!state?.editable || state.selected?.kind !== "camera" || state.selected.id !== edgeDrag.id)) {
      const d = edgeDrag; edgeDrag = null;
      if (camera.hasPointerCapture(d.pointerId)) camera.releasePointerCapture(d.pointerId);
    }
    const key = state ? JSON.stringify([state.footage, state.use, state.words, state.holds, state.highlights, state.pairs, state.selected?.kind === "camera" ? state.selected.id : null]) : null;
    const rebuild = mounting || key !== structure;
    structure = key;
    if (mode !== null && !anyAdd(mode)) mode = null;
    if (rebuild) renderLayout();
    if (rebuild || old?.editable !== state?.editable || old?.clockAvailable !== state?.clockAvailable) {
      refreshChoice();
      refreshMenu();
    }
    renderClock();
    if (state?.editable && pendingFocus) {
      if (doc.activeElement === camera) {
        const key = pendingFocus;
        const target = key.kind === "edge" ? edgeNodes.find(item => item.id === key.id && item.edge === key.edge)?.node :
          key.kind === "transition" ? pairNodes.find(item => item.pair.from === key.from && item.pair.to === key.to)?.node :
          laneNodes.find(item => item.kind === key.kind && item.id === key.id)?.node;
        focus(target);
      }
      pendingFocus = null;
    }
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
          items.some(item => item.id === node.dataset.itemId && item.startSeconds < state.use.endSeconds && item.endSeconds > state.use.startSeconds)) {
        closeMenu();
        clearMode();
        callbacks.onSelect({ kind, id: node.dataset.itemId });
      }
    });
  }

  listen(camera, "click", event => {
    const node = event.target.closest("button[data-from][data-to]");
    if (!node || !camera.contains(node) || !state?.editable ||
        !state.pairs.some(p => p.from === node.dataset.from && p.to === node.dataset.to)) return;
    closeMenu(); clearMode();
    callbacks.onSelect({ kind: "transition", from: node.dataset.from, to: node.dataset.to });
  });
  function edgeSample(phase, event) {
    const d = edgeDrag;
    if (!d) return;
    if (event) d.clientX = event.clientX;
    const x = d.clientX - track.getBoundingClientRect().left + d.offset;
    const position = nearestWordEdge(state?.words ?? [], geometry, x, d.edge);
    if (position === null) return;
    if (phase === "end" || phase === "cancel") {
      edgeDrag = null;
      if (camera.hasPointerCapture(d.pointerId)) camera.releasePointerCapture(d.pointerId);
      if (phase === "end") focus(edgeNodes.find(item => item.id === d.id && item.edge === d.edge)?.node);
    }
    callbacks.onHoldEdge?.({ phase, id: d.id, edge: d.edge, pointerId: d.pointerId, position });
    if ((phase === "end" || phase === "cancel") && doc.activeElement === camera)
      focus(edgeNodes.find(item => item.id === d.id && item.edge === d.edge)?.node);
  }
  listen(camera, "pointerdown", event => {
    const node = event.target.closest("button[data-edge]");
    if (!node || !camera.contains(node) || !state?.editable || edgeDrag || event.button !== 0) return;
    const hold = state.holds.find(h => h.id === node.dataset.holdId);
    if (!hold || state.selected?.kind !== "camera" || state.selected.id !== hold.id) return;
    const edge = node.dataset.edge, x = timeToX(geometry, hold[edge + "Seconds"]);
    event.preventDefault(); focus(camera); closeMenu(); clearMode();
    edgeDrag = { id: hold.id, edge, pointerId: event.pointerId, clientX: event.clientX,
      offset: x - (event.clientX - track.getBoundingClientRect().left) };
    camera.setPointerCapture(event.pointerId);
    edgeSample("start", event);
  });
  listen(camera, "pointermove", event => { if (edgeDrag?.pointerId === event.pointerId) edgeSample("move", event); });
  listen(camera, "pointerup", event => { if (edgeDrag?.pointerId === event.pointerId) edgeSample("end", event); });
  for (const type of ["pointercancel", "lostpointercapture"]) listen(camera, type, event => {
    if (edgeDrag?.pointerId === event.pointerId) edgeSample("cancel");
  });
  function seekPointer(event, pauseFirst) {
    seek(() => xToTime(geometry, event.clientX - track.getBoundingClientRect().left), pauseFirst);
  }
  listen(scrub, "pointerdown", event => {
    if (!canSeek() || event.button !== 0 || drag !== null) return;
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
  listen(viewport, "scroll", () => {
    positionMenu();
    if (edgeDrag) edgeSample("move");
  });
  listen(doc, "pointerdown", event => {
    if (menuWord !== null && !menu.contains(event.target) && !words.contains(event.target)) closeMenu();
  });
  listen(surface, "keydown", event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
    const focusedEdge = edgeNodes.find(item => item.node === event.target);
    if (focusedEdge && !edgeDrag && state?.editable && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      const h = state.holds.find(h => h.id === focusedEdge.id);
      const position = h && state.words.findIndex(w => w[focusedEdge.edge + "Seconds"] === h[focusedEdge.edge + "Seconds"]);
      if (position >= 0) {
        event.preventDefault(); event.stopPropagation();
        const sample = { id: h.id, edge: focusedEdge.edge, pointerId: -1, position };
        callbacks.onHoldEdge?.({ ...sample, phase: "start" });
        callbacks.onHoldEdge?.({ ...sample, phase: "end", position: position + (event.key === "ArrowLeft" ? -1 : 1) });
        return;
      }
    }
    if (event.key === "Escape" && edgeDrag) {
      event.preventDefault(); event.stopPropagation(); edgeSample("cancel"); return;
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
      if (edgeDrag) edgeSample("cancel");
      disposed = true;
      abort.abort();
      observer?.disconnect();
      surface.remove();
    },
  };
}
