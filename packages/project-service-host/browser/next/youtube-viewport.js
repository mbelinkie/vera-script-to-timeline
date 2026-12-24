import {
  MIN_SCALE, MAX_SCALE, validPage, rectReachesPage, rectOnPage, safeBounds, center, rectCenter,
  clientPoint, project, unproject, anchorAt, zoomAt, panBy, resizeView,
  fitHorizontal, fitRects, revealRect, wheelPixels, pinchMetrics, overlayAppearance, textPageScale,
} from "./youtube-viewport-model.js";
import { mountCapturePdfTextLayer } from "./capture-pdf-selection.js";

// The badge is at most 80px wide, centered above its frame; handles are
// 12px square. The clearance therefore covers their complete hit targets.
const CLEARANCE = 44;
const CORNERS = ["nw", "ne", "sw", "se"];
const keyOf = (kind, id) => JSON.stringify([kind, id]);
const delta = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const px = n => `${n}px`;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Mount an independent source viewport into a normally laid-out, sized root.
 * The owner loads youtube-viewport.css and supplies an authorized image URL,
 * logical page dimensions, overlay snapshots and callbacks (see .d.ts).
 * update replaces the input snapshot; navigation remains local. A new
 * sourceId (or imageSrc when absent), or changed page dimensions, resets fit.
 * Edit samples are raw page coordinates, not geometry mutations; the parent
 * owns draft rendering, constraints, commits, selection, history and playback.
 * dispose removes only this component's DOM, listeners and pending work.
 */
export function mountYouTubeViewport(root, initialProps, callbacks = {}) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const make = (tag, cls, parent) => {
    const node = doc.createElement(tag);
    node.className = cls;
    parent.append(node);
    return node;
  };
  const shell = make("div", "yt-viewport", root);
  const canvas = make("div", "yt-viewport__canvas", shell);
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "YouTube source page");
  const image = make("img", "yt-viewport__image", canvas);
  image.alt = "Captured YouTube page";
  // White behind any camera frame that reaches past the page.
  const mats = make("div", "yt-viewport__mats", canvas);
  canvas.insertBefore(mats, image);
  image.draggable = false;
  const textHost = make("div", "yt-viewport__text-page", canvas);
  textHost.hidden = true;
  const layer = make("div", "yt-viewport__overlays", canvas);
  const textDraft = make("div", "yt-viewport__text-draft", layer);
  const live = make("div", "yt-viewport__live", layer);
  const draft = make("div", "yt-viewport__draft", layer);
  const cameraGuides = ["x", "y"].map(axis => {
    const guide = make("div", "yt-viewport__camera-guide", layer);
    guide.dataset.axis = axis;
    guide.hidden = true;
    guide.setAttribute("aria-hidden", "true");
    return guide;
  });
  const toolbar = make("div", "yt-viewport__toolbar", shell);
  toolbar.setAttribute("role", "group");
  toolbar.setAttribute("aria-label", "Source page navigation");
  const buttons = [];
  const listeners = [];
  const listen = (el, type, fn, options) => {
    el.addEventListener(type, fn, options);
    listeners.push(() => el.removeEventListener(type, fn, options));
  };
  const button = (label, title, action) => {
    const el = make("button", "yt-viewport__button", toolbar);
    el.type = "button";
    el.textContent = label;
    el.setAttribute("aria-label", title);
    el.title = title;
    listen(el, "click", action);
    buttons.push(el);
    return el;
  };

  let props = initialProps, page = null, view = null, bounds = null, lastBounds = null;
  let fitMode = true, hideInactive = false, disposed = false, raf = null, space = false;
  let gesture = null, pinch = null;
  let textLayer = null, textLogical = null, textSelection = null, textEnabled = false, textPreview = null;
  function syncText(reset = false) {
    const enabled = !!(textLayer && textLogical && props.imageSrc && props.editable &&
      props.mode === "text" && !space && canNavigate());
    if (reset || enabled !== textEnabled) {
      textEnabled = false;
      textLayer?.setEnabled(false);
      textSelection = null;
      textDraft.replaceChildren();
      textEnabled = enabled;
      if (enabled) textLayer.setEnabled(true);
    }
    canvas.dataset.mode = textEnabled ? "text" : props.editable && props.mode === "draw" ? "draw" : "select";
  }
  function disposeText() {
    textEnabled = false;
    textLayer?.dispose(); textLayer = textLogical = textSelection = textPreview = null;
    textHost.hidden = true; textDraft.replaceChildren();
  }
  function mountText(options, preview) {
    if (disposed || !props.imageSrc) return;
    disposeText();
    if (textPageScale(options.page, page) === null) { options.onStatus?.("unavailable"); return; }
    textLogical = options.page;
    textPreview = preview;
    textHost.style.width = px(textLogical.width);
    textHost.style.height = px(textLogical.height);
    textHost.hidden = false;
    textLayer = mountCapturePdfTextLayer(textHost, { ...options, strictStart: true,
      onTerminal: selection => {
        if (!disposed && textEnabled) callbacks.onTextTerminal?.(props.textEpoch, selection);
      }
    }, selection => {
      textSelection = textEnabled ? selection : null;
      schedule();
    });
    syncText();
    schedule();
  }
  const pointers = new Map();
  const nodes = new Map();
  const sourceIdentity = p => p.sourceId ?? p.imageSrc;
  const selected = o => o.kind === "frame" ? props.selectedFrameId === o.id : props.selectedHighlightId === o.id;
  const visible = o => overlayAppearance(o, selected(o), hideInactive).visible;
  const drawable = (rect, kind) => kind === "frame" ? rectReachesPage(rect, page) : rectOnPage(rect, page);
  const overlays = () => {
    const result = new Map();
    for (const [kind, list] of [["frame", props.frames], ["highlight", props.highlights]]) {
      for (const o of list ?? []) {
        if (!o || typeof o.id !== "string" || !o.id || !drawable(o.rect, kind)) continue;
        const key = keyOf(kind, o.id);
        if (!result.has(key)) result.set(key, { ...o, kind, key });
      }
    }
    return result;
  };
  const selection = () => [...overlays().values()].find(o => selected(o));
  const canNavigate = () => !disposed && !!(page && view && bounds);
  const setView = (next, fit = false) => {
    if (!next || disposed) return;
    view = next;
    if (textEnabled) syncText(true);
    if (gesture?.type === "edit") gesture.paused = true;
    fitMode = fit;
    schedule();
  };
  const zoom = scale => {
    if (!canNavigate()) return;
    const target = selection();
    setView(anchorAt(target ? rectCenter(target.rect) : unproject(view, center(bounds)),
      center(bounds), scale, page, bounds));
  };
  const zoomOut = button("−", "Zoom out", () => zoom(view?.scale / 1.25));
  const zoomLabel = make("output", "yt-viewport__zoom", toolbar);
  zoomLabel.setAttribute("aria-label", "Source zoom");
  const zoomIn = button("+", "Zoom in", () => zoom(view?.scale * 1.25));
  button("Fit width", "Fit page width", () => setView(fitHorizontal(page, bounds), true));
  const fitAll = () => {
    if (canNavigate()) setView(fitRects(
      [...overlays().values()].filter(o => o.kind === "frame").map(o => o.rect), page, bounds, CLEARANCE));
  };
  const revealSelection = () => {
    const target = selection();
    if (target && canNavigate()) setView(revealRect(view, target.rect, page, bounds, CLEARANCE));
  };
  button("Show all frames", "Show all frames", fitAll);
  const hide = button("Hide inactive", "Hide inactive overlays", () => {
    hideInactive = !hideInactive;
    schedule();
  });

  function schedule() {
    if (!disposed && raf === null) raf = win.requestAnimationFrame(() => {
      raf = null;
      paint();
    });
  }

  function position(node, rect) {
    const p = project(view, rect);
    if (!p) return;
    node.style.left = px(p.x);
    node.style.top = px(p.y);
    node.style.width = px(rect.width * view.scale);
    node.style.height = px(rect.height * view.scale);
  }

  function createOverlay(o) {
    const hit = (cls, role) => {
      const node = make("div", cls, layer);
      node.dataset.overlayKey = o.key;
      node.dataset.hitRole = role;
      return node;
    };
    const outline = hit("yt-viewport__outline", "body");
    const badge = hit("yt-viewport__badge", "badge");
    const handles = CORNERS.map(c => hit("yt-viewport__handle", c));
    return { outline, badge, handles };
  }

  function removeOverlay(entry) {
    entry.outline.remove();
    entry.badge.remove();
    entry.handles.forEach(h => h.remove());
  }

  function paint() {
    if (disposed) return;
    const ready = canNavigate();
    for (const b of buttons) b.disabled = !ready;
    zoomLabel.textContent = ready ? `${Math.round(view.scale * 100)}%` : "—";
    zoomOut.disabled = !ready || view.scale <= MIN_SCALE;
    zoomIn.disabled = !ready || view.scale >= MAX_SCALE;
    hide.setAttribute("aria-pressed", String(hideInactive));
    syncText();
    image.hidden = !ready || !props.imageSrc;
    layer.hidden = mats.hidden = !ready;
    if (!ready) return;
    image.style.width = px(page.width);
    image.style.height = px(page.height);
    image.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`;
<<<<<<< HEAD
    if (textLogical) {
      const ratio = textPageScale(textLogical, page);
      if (ratio !== null) textHost.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.scale * ratio})`;
    }
    textDraft.replaceChildren();
    if (textEnabled && textSelection) {
      const boxes = textPreview?.(textSelection, textLogical, page, props.textShape) ?? [];
      for (const rect of boxes) if (rectOnPage(rect, page)) position(make("div", "yt-viewport__draft", textDraft), rect);
    }
    live.hidden = !rectOnPage(props.liveRect, page);
=======
    live.hidden = !rectReachesPage(props.liveRect, page);
>>>>>>> origin/main
    if (!live.hidden) position(live, props.liveRect);
    draft.hidden = !rectOnPage(props.draftRect, page);
    if (!draft.hidden) position(draft, props.draftRect);
    const dragging = props.editable && gesture?.type === "edit" && !gesture.paused && gesture.hit?.kind === "frame";
    for (const guide of cameraGuides) {
      const across = guide.dataset.axis === "x";
      const at = across ? props.cameraGuideX : props.cameraGuideY;
      guide.hidden = !dragging || !Number.isFinite(at) || at < 0 || at > (across ? page.width : page.height);
      if (!guide.hidden) guide.style[across ? "left" : "top"] =
        px(project(view, { x: across ? at : 0, y: across ? 0 : at })[across ? "x" : "y"] - 1);
    }
    const current = overlays();
    const white = [...current.values()].filter(o => o.kind === "frame" && visible(o)).map(o => o.rect);
    if (!live.hidden) white.push(props.liveRect);
    while (mats.children.length > white.length) mats.lastChild.remove();
    while (mats.children.length < white.length) make("div", "yt-viewport__mat", mats);
    white.forEach((rect, i) => position(mats.children[i], rect));
    for (const [key, entry] of nodes) {
      if (!current.has(key)) {
        removeOverlay(entry);
        nodes.delete(key);
      }
    }
    for (const o of current.values()) {
      if (!nodes.has(o.key)) nodes.set(o.key, createOverlay(o));
      const { outline, badge, handles } = nodes.get(o.key);
      const active = selected(o);
      const { state, trimStatus, visible: shown } = overlayAppearance(o, active, hideInactive);
      for (const node of [outline, badge, ...handles]) {
        node.dataset.kind = o.kind;
        node.dataset.overlayId = o.id;
        node.dataset.state = state;
        node.dataset.trimStatus = trimStatus;
        node.hidden = !shown;
      }
      if (!shown) continue;
      position(outline, o.rect);
      const p = project(view, o.rect);
      const w = o.rect.width * view.scale, h = o.rect.height * view.scale;
      const label = o.label ?? o.id;
      outline.setAttribute("aria-label", label);
      outline.title = label;
      badge.hidden = !!o.hideLabel;
      if (badge.textContent !== label) {
        badge.textContent = label;
        badge.title = label;
      }
      badge.style.left = px(p.x + w / 2);
      badge.style.top = px(p.y - 4);
      for (let i = 0; i < handles.length; i++) {
        const handle = handles[i];
        handle.hidden = !active;
        handle.style.left = px(p.x + (i % 2 ? w : 0));
        handle.style.top = px(p.y + (i >= 2 ? h : 0));
      }
    }
  }

  function measure() {
    if (disposed) return;
    const rect = shell.getBoundingClientRect();
    const next = safeBounds(rect.width, rect.height);
    if (next && page) {
      if (!view || fitMode) view = fitHorizontal(page, next);
      else if (lastBounds && (lastBounds.right !== next.right || lastBounds.bottom !== next.bottom)) {
        view = resizeView(view, lastBounds, next, page);
        if (textEnabled) syncText(true);
        if (gesture?.type === "edit") gesture.paused = true;
      }
      lastBounds = next;
    }
    bounds = next;
    if (!bounds) cancelAll();
    syncText();
    schedule();
  }

  const local = e => clientPoint({ x: e.clientX, y: e.clientY }, shell.getBoundingClientRect());
  const hitAt = e => {
    const el = e.target.closest?.("[data-overlay-key]");
    if (!el || !layer.contains(el)) return null;
    const o = overlays().get(el.dataset.overlayKey);
    if (!o || !visible(o)) return null;
    const role = el.dataset.hitRole;
    if (CORNERS.includes(role) && !selected(o)) return null;
    return { id: o.id, kind: o.kind, role };
  };
  const inPage = p => p && page && p.x >= 0 && p.y >= 0 && p.x <= page.width && p.y <= page.height;

  // A single edit owns its immutable page anchor and pointer ID. Only
  // cancellation may be emitted after editable becomes false.
  function emit(g, phase, point, screenPoint = g.lastScreen) {
    if (!point || !screenPoint || (phase !== "cancel" && (!props.editable || disposed))) return;
    g.lastPage = point;
    g.lastScreen = screenPoint;
    callbacks.onEditIntent?.({
      phase, pointerId: g.id, hit: g.hit ? { ...g.hit } : null,
      start: { ...g.startPage }, point: { ...point },
      startScreen: { ...g.origin }, screenPoint: { ...screenPoint }, scale: view?.scale ?? g.startScale,
      ...(g.hit?.kind === "frame" ? { altKey: g.altKey, metaKey: g.metaKey } : {}),
    });
  }
  function cancelGesture() {
    const g = gesture;
    gesture = null;
    if (g?.type === "edit") emit(g, "cancel", g.lastPage);
  }
  function release(id) {
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  function cancelAll() {
    pinch = null;
    const ids = [...pointers.keys()];
    pointers.clear();
    for (const id of ids) release(id);
    cancelGesture();
  }

  function startPinch() {
    cancelGesture();
    const ids = [...pointers.keys()].filter(id => pointers.get(id).touch).slice(0, 2);
    if (ids.length !== 2 || !canNavigate()) return;
    const metrics = pinchMetrics(pointers.get(ids[0]).local, pointers.get(ids[1]).local);
    pinch = { ids, metrics, scale: view.scale, anchor: metrics && unproject(view, metrics.midpoint) };
  }

  function down(e) {
    if (!canNavigate() || ![0, 1].includes(e.button) || pointers.has(e.pointerId)) return;
    if (textEnabled && e.button === 0 && !space && textHost.contains(e.target)) {
      // Native Range owns this press; preventDefault or canvas capture would
      // destroy the shared layer's word hit and drag.
      canvas.focus({ preventScroll: true });
      return;
    }
    const p = local(e);
    if (!p) return;
    const touch = e.pointerType === "touch";
    if (pointers.size && (!touch || [...pointers.values()].some(v => !v.touch))) return;
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    pointers.set(e.pointerId, { local: p, touch });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size >= 2) {
      if (!pinch) startPinch();
      return;
    }
    const hit = hitAt(e), logical = unproject(view, p);
    const pan = space || e.button === 1;
    // In draw mode the page (including frame/box interiors) is drawable.
    // Badges and selected corner handles retain their explicit hit roles.
    const drawing = props.editable && props.mode === "draw" && (!hit || hit.role === "body");
    const editing = props.editable && hit && hit.role !== "badge" &&
      selected({ kind: hit.kind, id: hit.id });
    const base = { id: e.pointerId, last: p, origin: p, hit, startPage: logical, lastPage: logical,
      lastScreen: p, startScale: view.scale, altKey: e.altKey, metaKey: e.metaKey };
    if (!pan && drawing && inPage(logical)) {
      gesture = { ...base, hit: null, type: "edit", paused: false };
      emit(gesture, "start", logical);
    } else if (!pan && hit && logical) {
      // A click selects; moving a selected body/handle initiates editing.
      gesture = { ...base, type: editing ? "pending-edit" : "pending-select" };
    } else {
      gesture = { ...base, type: "pan" };
    }
  }

  function move(e) {
    const pointer = pointers.get(e.pointerId);
    if (!pointer || !canNavigate()) return;
    const p = local(e);
    if (!p) return;
    pointer.local = p;
    e.preventDefault();
    if (pinch) {
      if (!pinch.ids.includes(e.pointerId)) return;
      const metrics = pinchMetrics(...pinch.ids.map(id => pointers.get(id)?.local));
      if (!metrics) return;
      if (!pinch.metrics) {
        pinch.metrics = metrics;
        pinch.anchor = unproject(view, metrics.midpoint);
        pinch.scale = view.scale;
      }
      setView(anchorAt(pinch.anchor, metrics.midpoint,
        pinch.scale * metrics.distance / pinch.metrics.distance, page, bounds));
      return;
    }
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    g.altKey = e.altKey; g.metaKey = e.metaKey;
    const movement = delta(p, g.last);
    g.last = p;
    const panning = space || (e.buttons & 4) !== 0;
    if (g.type === "pan" || panning) {
      if (g.type === "edit") g.paused = true;
      else g.type = "pan";
      setView(panBy(view, movement, page, bounds));
      return;
    }
    if (g.type === "pending-select" && distance(p, g.origin) >= 3) {
      g.type = "pan";
      setView(panBy(view, delta(p, g.origin), page, bounds));
      return;
    }
    if (g.type === "pending-edit" && distance(p, g.origin) >= 3) {
      if (!props.editable) { g.type = "pan"; return; }
      g.type = "edit";
      emit(g, "start", g.startPage);
    }
    if (gesture === g && g.type === "edit") {
      g.paused = false;
      emit(g, "move", unproject(view, p), p);
    }
  }

  function finish(e, cancelled) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    release(e.pointerId);
    if (pinch) {
      if (pinch.ids.includes(e.pointerId)) {
        pinch = null;
        if (pointers.size >= 2 && canNavigate()) startPinch();
        else if (pointers.size === 1 && !cancelled) {
          const [id, p] = pointers.entries().next().value;
          gesture = { id, last: p.local, type: "pan" };
        }
      }
    } else if (gesture?.id === e.pointerId) {
      const g = gesture;
      gesture = null;
      g.altKey = e.altKey; g.metaKey = e.metaKey;
      const logical = unproject(view, local(e));
      if (g.type === "edit") {
        const abort = cancelled || !canNavigate() || !props.editable || space || g.paused || !logical;
        emit(g, abort ? "cancel" : "end", abort ? g.lastPage : logical, abort ? g.lastScreen : local(e));
      } else if (!cancelled && !space && canNavigate() &&
        (g.type === "pending-select" || g.type === "pending-edit") &&
        distance(local(e) ?? g.origin, g.origin) < 3) {
        const o = overlays().get(keyOf(g.hit.kind, g.hit.id));
        if (o && visible(o)) callbacks.onSelect?.({ id: g.hit.id, kind: g.hit.kind });
      }
    }
  }

  function wheel(e) {
    if (!canNavigate()) return;
    const zooming = e.ctrlKey || e.metaKey;
    const d = wheelPixels(e.deltaX, e.deltaY, e.deltaMode, !zooming && e.shiftKey, canvas.clientHeight);
    const p = local(e);
    if (!d || !p) return;
    e.preventDefault();
    if (pinch) return;
    if (gesture?.type.startsWith("pending")) gesture.type = "pan";
    if (zooming) {
      const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * Math.exp(-d.y * .002)));
      setView(zoomAt(view, p, scale, page, bounds));
    } else setView(panBy(view, { x: -d.x, y: -d.y }, page, bounds));
  }

  // Pointer events carry modifiers while moving; keyboard events also update
  // the last sample when a camera drag is held still. Never promote a click,
  // resume a paused edit, or intercept the browser's Command shortcuts.
  function modifierChange(e) {
    const g = gesture;
    if (!g || g.type !== "edit" || g.paused || space || g.hit?.kind !== "frame" ||
        !props.editable || !canNavigate() || !["Alt", "Meta"].includes(e.key)) return;
    if (g.altKey === e.altKey && g.metaKey === e.metaKey) return;
    g.altKey = e.altKey; g.metaKey = e.metaKey;
    emit(g, "move", g.lastPage, g.lastScreen);
  }

  listen(canvas, "pointerdown", down);
  listen(canvas, "pointermove", move);
  listen(canvas, "pointerup", e => finish(e, false));
  listen(canvas, "pointercancel", e => finish(e, true));
  listen(canvas, "lostpointercapture", e => finish(e, true));
  listen(canvas, "wheel", wheel, { passive: false });
  listen(canvas, "keydown", e => {
    if (e.code === "Space") { space = true; syncText(); e.preventDefault(); }
    else if (e.key === "Escape") { cancelAll(); e.preventDefault(); }
    else modifierChange(e);
  });
  listen(canvas, "keyup", e => {
    if (e.code === "Space") { space = false; syncText(); e.preventDefault(); }
    else modifierChange(e);
  });
  const blur = event => {
    const wasSpace = space; space = false;
    if (wasSpace || event.currentTarget === win) syncText(true);
    if (gesture?.hit?.kind === "frame") cancelAll();
  };
  listen(canvas, "blur", blur);
  listen(win, "blur", blur);
  const observer = new win.ResizeObserver(measure);
  observer.observe(shell);

  function update(next) {
    if (disposed) return;
    const changed = sourceIdentity(next) !== sourceIdentity(props) ||
      next.pageWidth !== props.pageWidth || next.pageHeight !== props.pageHeight;
    const modeChanged = next.mode !== props.mode || next.editable !== props.editable || next.textEpoch !== props.textEpoch;
    if (changed) disposeText();
    if (changed || modeChanged) cancelAll();
    if (disposed) return;
    props = next;
    const candidate = { width: props.pageWidth, height: props.pageHeight };
    page = validPage(candidate) ? candidate : null;
    if (changed || !page) {
      view = null;
      lastBounds = null;
      fitMode = true;
    }
    if (props.imageSrc) {
      if (image.getAttribute("src") !== props.imageSrc) image.src = props.imageSrc;
    } else image.removeAttribute("src");
    if (gesture?.hit) {
      const o = overlays().get(keyOf(gesture.hit.kind, gesture.hit.id));
      if (!o || !visible(o)) cancelAll();
    }
    measure();
    syncText(modeChanged);
  }

  update(initialProps);
  return {
    update,
    mountText,
    fitAll,
    revealSelection,
    // Snapshot, not a reference to mutable navigation state.
    getView: () => canNavigate() ? { ...view } : null,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        cancelAll();
      } finally {
        disposeText();
        observer.disconnect();
        if (raf !== null) win.cancelAnimationFrame(raf);
        for (const unlisten of listeners) unlisten();
        nodes.clear();
        shell.remove();
      }
    },
  };
}
