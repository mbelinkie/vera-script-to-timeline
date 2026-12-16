import { mountYouTubeViewport } from "./youtube-viewport.js";
import { mountYoutubeTimeline } from "./youtube-timeline.js";
import { overlaps, validateTimeline, wordAction } from "./youtube-timeline-model.js";
import { appliedInspectorWidth, preferredInspectorWidth, selectionFromViewport,
  selectionFromTimeline, viewportSelection, reconcileSelection } from "./youtube-presentation-model.js";

import { addCameraFrame, cameraLayout, changeCameraEdge, changeCameraTransition, changeCameraCrop, deleteCameraFrame } from "./youtube-camera-editor-model.js";

import { bounds } from "./youtube-camera-holds.js";

const cropRect = crop => ({ ...crop, height: crop.width * 9 / 16 });
const labelFor = (items, id) => items?.find(item => item.id === id);
const WIDTH_KEY = "vera.next.youtubePresentation.inspectorWidth";
const MIN_CANVAS = 300;
const DIVIDER = 8;

// One session owns the acknowledged projection and ephemeral gesture preview.
// Only the trusted writer commits; there is no second document or playback clock.
export function createPresentationEditorController({ projection, current, publish, intent, close, commit, preferred }) {
  let saved = projection.saved;
  let timeline = validateTimeline(projection.timeline);
  let ready = projection.resolution?.status === "ready" ? projection.resolution : null;
  let imageSrc = null, selection = null, pending = null, gesture = null, disposed = false;
  let edgeGesture = null;
  let width = preferredInspectorWidth(preferred), busy = false, message = "";
  const active = () => !disposed && current();
  const editable = () => !busy && !!(saved?.enabled && ready && timeline && imageSrc);
  const base = () => projection.timing.status === "word" && timeline ? projection.timing.sourceBasis : null;
  const layoutFor = frames => base() && saved ? cameraLayout({ ...saved, frames }, base()) : null;
  const snapshot = () => {
    const displayedFrames = edgeGesture?.frames ?? gesture?.frames ?? saved?.frames ?? [];
    const layout = layoutFor(displayedFrames);
    const holds = layout?.holds.map(h => ({
      id: h.id, label: labelFor(ready?.frames, h.id)?.label,
      startSeconds: timeline.words[h.start].startSeconds, endSeconds: timeline.words[h.end].endSeconds,
    })) ?? timeline?.holds;
    const pair = selection?.kind === "transition" && layout?.pairs.find(p => p.from === selection.from && p.to === selection.to);
    const edgeControls = [];
    const ordered = layout?.holds.slice().sort((a,b) => a.start-b.start) ?? [];
    function edgeControl(id, edge) {
      const i = ordered.findIndex(h => h.id === id);
      if (i < 0) return;
      const h = ordered[i], [min,max] = bounds(ordered[i-1], h, ordered[i+1], timeline.words.length)[edge];
      edgeControls.push({ id, edge, position: h[edge], min, max, label: labelFor(ready?.frames,id)?.label,
        word: timeline.words[h[edge]].text });
    }
    if (pair) { edgeControl(pair.from, "end"); edgeControl(pair.to, "start"); }
    else if (selection?.kind === "camera") { edgeControl(selection.id, "start"); edgeControl(selection.id, "end"); }
    const earlier = pair && holds.find(h => h.id === pair.from), later = pair && holds.find(h => h.id === pair.to);
    const transition = pair ? { ...pair, fromLabel: earlier.label, toLabel: later.label,
      duration: pair.canMove ? later.startSeconds - earlier.endSeconds : 0 } : null;
    const frames = (imageSrc ? displayedFrames : []).map(frame => {
      const label = labelFor(ready?.frames, frame.id);
      const hold = holds?.find(h => h.id === frame.id);
      return { id: frame.id, rect: cropRect(frame.crop), label: label?.label,
        inactive: !hold || !overlaps(hold, timeline.use) };
    });
    const highlights = (imageSrc ? saved?.groups ?? [] : []).flatMap(group => {
      const label = labelFor(ready?.groups, group.id);
      return group.boxes.map(box => ({ id: box.id, rect: box, label: label?.label, inactive: !label || label.status === "inactive" }));
    });
    const item = selection?.kind === "camera" ? displayedFrames.find(frame => frame.id === selection.id)
      : selection?.kind === "highlight" ? saved.groups.find(group => group.id === selection.id) : null;
    let selectedLabel = selection && selection.kind !== "transition"
      ? labelFor(selection.kind === "camera" ? ready?.frames : ready?.groups, selection.id) : null;
    if (selection?.kind === "camera" && selectedLabel && edgeGesture?.frames) {
      const hold = holds.find(h => h.id === selection.id);
      selectedLabel = { ...selectedLabel, status: !overlaps(hold, timeline.use) ? "inactive" :
        hold.startSeconds < timeline.use.startSeconds || hold.endSeconds > timeline.use.endSeconds ? "clipped" : "active" };
    }
    return {
      selection, item, pending, busy, message, transition, edgeControls, preferredWidth: width,
      selectedLabel,
      viewport: { pageWidth: projection.pageWidth, pageHeight: projection.pageHeight, imageSrc,
        sourceId: imageSrc ? saved.capture.rasterDigest : undefined, frames, highlights,
        ...viewportSelection(selection, saved), liveRect: imageSrc && (selection?.kind === "camera" && item ? cropRect(item.crop)
          : projection.staticPreview ? cropRect(projection.staticPreview.crop) : null),
        editable: editable(), mode: "select" },
      timeline: timeline ? { ...timeline, holds, pairs: layout?.pairs ?? [], sourceTimeSeconds: null, playing: false, clockAvailable: false,
        editable: editable(), selected: selection?.kind === "transition" ? selection : selection && { kind: selection.kind, id: selection.id } } : null,
    };
  };
  const change = () => { if (active()) publish(snapshot()); };
  const emit = value => { if (active()) intent({ identity: projection.identity, ...value }); };
  const cancel = () => {
    const addition = pending, editing = gesture;
    pending = null; gesture = null; edgeGesture = null;
    if (addition) emit({ type: "cancel-add", kind: addition.kind, anchor: addition.anchor });
    if (editing?.target.kind === "highlight")
      emit({ type: "geometry", selection: editing.target, sample: { ...editing.sample, phase: "cancel" } });
  };
  const select = next => {
    if (!active() || busy || !saved?.enabled || !imageSrc || !next) return;
    cancel(); selection = next; change();
  };
  const submit = (frames, label, nextSelection = selection) => {
    if (!active() || !editable() || !frames) return;
    // The mount claims the operation synchronously before the writer queues it.
    commit(projection, { frames, groups: structuredClone(saved.groups) }, label, nextSelection);
  };
  return {
    snapshot,
    begin() {
      if (!active() || busy) return false;
      cancel(); busy = true; message = ""; change(); return true;
    },
    refresh(next, desired = selection) {
      if (disposed || !busy) return false;
      projection = next; saved = next.saved;
      timeline = validateTimeline(next.timeline);
      ready = next.resolution?.status === "ready" ? next.resolution : null;
      selection = reconcileSelection(desired, saved);
      busy = false; message = ""; change(); return true;
    },
    resume(reason) {
      if (!active() || !busy) return;
      busy = false; message = reason || ""; change();
    },
    setEdge(id, edge, position) {
      if (!active() || !editable() || !base() || !Number.isSafeInteger(position) || gesture || edgeGesture ||
          !snapshot().edgeControls.some(c => c.id === id && c.edge === edge)) return;
      cancel();
      submit(changeCameraEdge(saved, base(), id, edge, position), "Change camera hold");
    },
    setTransition(outgoing) {
      if (!active() || !editable() || !base() || selection?.kind !== "transition") return;
      cancel();
      submit(changeCameraTransition(saved, base(), selection.from, selection.to, outgoing), "Change camera transition");
    },
    deleteCamera() {
      if (selection?.kind === "camera" && editable() && active()) {
        cancel();
        submit(deleteCameraFrame(saved, selection.id), "Delete camera frame", null);
      }
    },
    capture(src) {
      if (!active() || projection.captureStatus !== "ready" || !projection.capture || !saved?.enabled) return;
      imageSrc = src; change();
    },
    viewportCallbacks: {
      onSelect(hit) { select(selectionFromViewport(hit, saved)); },
      onEditIntent(sample) {
        if (!active() || !editable()) return;
        const target = selectionFromViewport(sample.hit, saved);
        if (sample.phase === "start") {
          if (!target || !selection || target.kind !== selection.kind || target.id !== selection.id ||
              target.boxId !== selection.boxId) return;
          if (gesture || edgeGesture) return;
          gesture = { pointerId: sample.pointerId, target, sample, start: sample.start, hit: sample.hit };
        }
        if (!gesture || gesture.pointerId !== sample.pointerId || !target ||
            target.kind !== gesture.target.kind || target.id !== gesture.target.id || target.boxId !== gesture.target.boxId) return;
        const editing = gesture;
        if (sample.hit?.role !== editing.hit?.role) return;
        editing.sample = sample;
        if (editing.target.kind === "camera") {
          if (sample.phase === "cancel") { gesture = null; change(); return; }
          const candidate = changeCameraCrop(saved, target.id, { ...sample, start: editing.start, hit: editing.hit });
          if (sample.phase === "end") {
            gesture = null;
            if (candidate) submit(candidate, "Change camera crop");
            change();
          } else {
            editing.frames = candidate;
            change();
          }
        } else {
          if (sample.phase === "end" || sample.phase === "cancel") gesture = null;
          emit({ type: "geometry", selection: editing.target, sample });
        }
      },
    },
    timelineCallbacks: {
      // Transport requires the later genuine composite clock (#1522).
      onSeek() {}, onPlay() {}, onPause() {},
      onSelect(hit) { select(selectionFromTimeline(hit, selection, saved)); },
      onHoldEdge(sample) {
        if (!active() || !editable() || !base() || !Number.isSafeInteger(sample.position) ||
            !["start","end"].includes(sample.edge)) return;
        if (sample.phase === "start") {
          if (gesture || edgeGesture || selection?.kind !== "camera" || selection.id !== sample.id) return;
          edgeGesture = { id: sample.id, edge: sample.edge, pointerId: sample.pointerId };
          return;
        }
        if (!edgeGesture || edgeGesture.id !== sample.id || edgeGesture.edge !== sample.edge ||
            edgeGesture.pointerId !== sample.pointerId) return;
        if (sample.phase === "cancel") { edgeGesture = null; change(); return; }
        const candidate = changeCameraEdge(saved, base(), sample.id, sample.edge, sample.position);
        if (sample.phase === "end") {
          edgeGesture = null; submit(candidate, "Change camera hold"); change();
        } else if (sample.phase === "move") { edgeGesture.frames = candidate; change(); }
      },
      onAdd({ kind, wordId }) {
        if (!active() || !wordAction(timeline, wordId, kind, editable()) || projection.timing.status !== "word") return;
        const ordinal = projection.timing.sourceBasis.holds.findIndex(hold => hold.ref.tokenId === wordId);
        const hold = projection.timing.sourceBasis.holds[ordinal];
        if (!hold || hold.text !== timeline.words.find(word => word.id === wordId)?.text) return;
        cancel();
        if (kind === "camera") {
          const id = globalThis.crypto.randomUUID();
          submit(addCameraFrame(projection, wordId, id), "Add camera frame", { kind: "camera", id });
          change();
          return;
        }
        pending = { kind, anchor: { ref: { ...hold.ref }, text: hold.text, ordinal } };
        selection = null; change(); emit({ type: "add", ...pending });
      },
    },
    cancel() { if (active() && !busy) { cancel(); change(); } },
    resize(available) { return appliedInspectorWidth(width, available, MIN_CANVAS, DIVIDER); },
    setWidth(value) { if (active()) width = preferredInspectorWidth(value); return width; },
    done() { if (disposed || (!active() && !busy)) return; cancel(); disposed = true; close(); },
    dispose() { disposed = true; pending = gesture = edgeGesture = null; },
  };
}

// Position within the script workspace, not over or in the existing Library.
export function mountYouTubePresentationEditor({ frame, card, projection, current, onDone, commit }) {
  const doc = frame.ownerDocument, win = doc.defaultView;
  const abort = new win.AbortController();
  const listen = (node, type, fn) => node.addEventListener(type, fn, { signal: abort.signal });
  const make = (tag, cls, parent, text) => {
    const node = doc.createElement(tag); node.className = cls;
    if (text !== undefined) node.textContent = text;
    parent.append(node); return node;
  };
  const button = (parent, label, action) => {
    const node = make("button", "yt-editor__button", parent, label);
    node.type = "button"; listen(node, "click", action); return node;
  };
  const shell = make("section", "yt-editor", frame);
  shell.setAttribute("aria-label", "YouTube presentation editor");
  shell.setAttribute("role", "dialog");
  const header = make("header", "yt-editor__header", shell);
  const title = make("div", "yt-editor__identity", header);
  make("h2", "yt-editor__title", title, "YouTube presentation");
  make("p", "yt-editor__clip", title, card.title);
  const saveStatus = make("p", "yt-editor__hint", header); saveStatus.setAttribute("role", "status");
  const done = button(header, "Done", () => controller.done());
  const upper = make("div", "yt-editor__upper", shell);
  const source = make("section", "yt-editor__source", upper);
  make("h3", "yt-editor__heading", source, "Source page");
  const sourceMount = make("div", "yt-editor__viewport", source);
  const sourceStatus = make("p", "yt-editor__hint", source, "Capture unavailable");
  sourceStatus.setAttribute("role", "status");
  const divider = make("div", "yt-editor__divider", upper);
  divider.tabIndex = 0; divider.setAttribute("role", "separator");
  divider.setAttribute("aria-label", "Inspector width");
  divider.setAttribute("aria-orientation", "vertical");
  divider.setAttribute("aria-valuemin", "260"); divider.setAttribute("aria-valuemax", "560");
  const inspector = make("aside", "yt-editor__inspector", upper);
  make("h3", "yt-editor__heading", inspector, "Preview");
  const preview = make("div", "yt-editor__preview", inspector);
  const shot = make("img", "yt-editor__shot", preview); shot.alt = "Static audience camera view"; shot.hidden = true;
  const previewStatus = make("p", "yt-editor__preview-status", preview, "Capture unavailable");
  previewStatus.setAttribute("role", "status");
  make("p", "yt-editor__hint", inspector, "Static camera preview · playback not available");
  const details = make("section", "yt-editor__details", inspector);
  details.setAttribute("aria-label", "Presentation inspector");
  details.tabIndex = -1;
  const timelineMount = make("div", "yt-editor__timeline", shell);
  let preferred;
  try { const stored = win.localStorage.getItem(WIDTH_KEY); preferred = stored === null ? undefined : Number(stored); } catch { /* UI only */ }
  let viewport, timeline, url, decoded = false, disposed = false, drag = null, detailsFocus = null;
  const controller = createPresentationEditorController({ projection, current: () => !disposed && current(),
    preferred, close: onDone, commit, publish: render,
    intent: detail => {
      // Downstream owners may consume this exact versioned intent; this shell
      // neither creates draft geometry nor reports a persisted change.
      shell.dispatchEvent(new win.CustomEvent("vera:youtube-presentation-intent", { bubbles: true, detail }));
    } });
  function render(state) {
    if (disposed) return;
    saveStatus.textContent = state.busy ? "Saving presentation…" : state.message;
    shell.setAttribute("aria-busy", String(state.busy));
    viewport?.update(state.viewport);
    sourceStatus.hidden = !!state.viewport.imageSrc;
    timeline?.update(state.timeline);
    const crop = state.viewport.liveRect;
    if (state.viewport.imageSrc && crop) {
      shot.style.width = 100 * projection.pageWidth / crop.width + "%";
      shot.style.left = -100 * crop.x / crop.width + "%";
      shot.style.top = -100 * crop.y / crop.height + "%";
      shot.hidden = false; previewStatus.hidden = true;
    } else {
      shot.hidden = true; previewStatus.hidden = false;
      if (state.viewport.imageSrc) previewStatus.textContent = "Camera preview needs verified timing";
    }
    const hadDetailsFocus = details.contains(doc.activeElement);
    if (hadDetailsFocus && doc.activeElement !== details) detailsFocus = doc.activeElement.dataset.focusKey ?? null;
    if (!hadDetailsFocus) detailsFocus = null;
    details.replaceChildren();
    if (state.pending) {
      make("h3", "yt-editor__heading", details, state.pending.kind === "camera" ? "Add camera frame" : "Add highlight");
      make("p", "", details, 'Starting at “' + state.pending.anchor.text + '”.');
      make("p", "yt-editor__hint", details, "Creating and saving geometry is not available yet.");
      button(details, "Cancel", () => controller.cancel());
    } else if (state.transition) {
      const pair = state.transition;
      make("h3", "yt-editor__heading", details, "Transition " + pair.fromLabel + " → " + pair.toLabel);
      make("p", "", details, pair.gap + " intervening words · " + pair.duration.toFixed(2) + " s");
      const choices = make("div", "yt-editor__transition-types", details);
      for (const [type, label] of [["ease", "Eased"], ["linear", "Linear"], ["cut", "Cut"]]) {
        const choice = button(choices, label, () => controller.setTransition(type));
        choice.dataset.focusKey = "transition:" + type;
        choice.setAttribute("aria-pressed", String(pair.effective === type));
        choice.disabled = !state.viewport.editable || !pair.canMove;
      }
      if (!pair.canMove) make("p", "yt-editor__hint", details, "Touching holds cut. Leave at least one word between them to enable moves.");
    } else if (state.item) {
      const item = state.item;
      make("h3", "yt-editor__heading", details, (state.selection.kind === "camera" ? "Camera frame" : "Highlight") +
        (state.selectedLabel ? " " + state.selectedLabel.label : ""));
      make("p", "", details, state.selectedLabel?.status ?? "Timing needs review");
      if (state.selection.kind === "camera") {
        make("p", "", details, 'Hold: “' + item.first.text + '” – “' + item.last.text + '”');
        make("p", "", details, "Crop: " + item.crop.width + " × " + item.crop.width * 9 / 16);
        const remove = button(details, "Delete camera frame", () => controller.deleteCamera());
        remove.dataset.focusKey = "delete:" + item.id;
        remove.disabled = !state.viewport.editable;
        make("p", "yt-editor__hint", details, "Drag the frame or a corner to change its crop.");
      } else {
        make("p", "", details, 'On: “' + item.on.text + '”' + (item.off ? ' · Off: “' + item.off.text + '”' : " · Through end"));
        const box = item.boxes.find(value => value.id === state.selection.boxId);
        make("p", "", details, item.boxes.length + " boxes" + (box ? " · Selected: " + box.width + " × " + box.height : ""));
      }
      if (state.selection.kind === "highlight")
        make("p", "yt-editor__hint", details, "Geometry and timing editing is not available yet.");
    } else {
      make("h3", "yt-editor__heading", details, "Presentation");
      make("p", "", details, projection.timeline ? "Choose a word to add a camera frame or highlight, or select an existing item."
        : "Verified word timing is unavailable. Saved work is kept.");
      if (!state.viewport.imageSrc) make("p", "yt-editor__hint", details, "An authorized page capture is required to edit.");
    }
    for (const c of state.edgeControls) {
      const row = make("div", "yt-editor__edge", details);
      make("span", "", row, "Frame " + c.label + " " + c.edge + ": “" + c.word + "” (word " + (c.position+1) + ")");
      for (const [delta, label] of [[-1, "Earlier"], [1, "Later"]]) {
        const control = button(row, label, () => controller.setEdge(c.id, c.edge, c.position + delta));
        control.dataset.focusKey = c.id + ":" + c.edge + ":" + delta;
        control.setAttribute("aria-label", "Frame " + c.label + " " + c.edge + " " + label.toLowerCase());
        control.disabled = !state.viewport.editable || c.position + delta < c.min || c.position + delta > c.max;
      }
    }
    if (hadDetailsFocus) {
      const enabled = [...details.querySelectorAll("button:not(:disabled)")];
      const target = enabled.find(node => node.dataset.focusKey === detailsFocus) ?? enabled[0] ?? details;
      target.focus({ preventScroll: true });
    }
  }
  const initial = controller.snapshot();
  viewport = mountYouTubeViewport(sourceMount, initial.viewport, {
    ...controller.viewportCallbacks,
    onSelect(hit) { if (current() && !disposed) { controller.viewportCallbacks.onSelect(hit); viewport.revealSelection(); } },
  });
  timeline = mountYoutubeTimeline(timelineMount, initial.timeline, {
    ...controller.timelineCallbacks,
    onSelect(hit) { if (current() && !disposed) { controller.timelineCallbacks.onSelect(hit); viewport.revealSelection(); } },
  });
  render(initial);

  function position() {
    if (disposed) return;
    const workspace = doc.getElementById("next-page-scroller") ?? frame;
    const rect = workspace.getBoundingClientRect();
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    shell.style.left = left + "px"; shell.style.top = top + "px";
    shell.style.width = Math.max(0, Math.min(rect.right, win.innerWidth) - left) + "px";
    shell.style.height = Math.max(0, Math.min(rect.bottom, win.innerHeight) - top) + "px";
    layout();
  }
  function layout() {
    const applied = controller.resize(upper.clientWidth);
    upper.classList.toggle("is-stacked", applied === null);
    if (applied !== null) upper.style.setProperty("--inspector-width", applied + "px");
    divider.setAttribute("aria-valuenow", String(applied ?? controller.snapshot().preferredWidth));
    divider.setAttribute("aria-valuetext", applied === null ? "Stacked layout" : applied + " pixels");
  }
  function remember(value) {
    if (disposed || !current()) return;
    const width = controller.setWidth(value);
    try { win.localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* UI only */ }
    layout();
  }
  listen(divider, "pointerdown", event => {
    if (event.button !== 0 || drag !== null || !current()) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, width: inspector.getBoundingClientRect().width };
    divider.setPointerCapture(event.pointerId);
  });
  listen(divider, "pointermove", event => {
    if (drag?.id === event.pointerId && event.clientX !== drag.x) remember(drag.width + drag.x - event.clientX);
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) listen(divider, name, event => {
    if (drag?.id === event.pointerId) drag = null;
  });
  listen(divider, "dblclick", () => remember(undefined));
  listen(divider, "keydown", event => {
    const applied = controller.resize(upper.clientWidth);
    const value = { ArrowLeft: applied + 10, ArrowRight: applied - 10, Home: 260, End: 560 }[event.key];
    if (value !== undefined && applied !== null) { event.preventDefault(); remember(value); }
  });
  listen(win, "resize", position);
  listen(shell, "keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); controller.done(); }
  });
  const observer = new win.ResizeObserver(position);
  observer.observe(frame);
  const workspace = doc.getElementById("next-page-scroller");
  if (workspace) observer.observe(workspace);
  position();
  done.focus({ preventScroll: true });

  // A single owned URL, decoded before either surface advertises readiness.
  // The host has already verified the exact raster pin and digest.
  const capture = projection.capture;
  if (projection.captureStatus === "ready" && capture?.mimeType === "image/png" &&
      capture.pin.rasterDigest === projection.saved?.capture.rasterDigest &&
      capture.pin.captureId === projection.saved.capture.captureId &&
      capture.pin.revisionId === projection.saved.capture.revisionId) {
    previewStatus.textContent = sourceStatus.textContent = "Loading capture…";
    try {
      const bytes = Uint8Array.from(win.atob(capture.base64), char => char.charCodeAt(0));
      url = win.URL.createObjectURL(new win.Blob([bytes], { type: capture.mimeType }));
      shot.src = url;
      void shot.decode().then(() => {
        if (disposed) return;
        if (shot.naturalWidth !== capture.width || shot.naturalHeight !== capture.height) throw new Error("Capture size changed");
        decoded = true;
        if (current()) controller.capture(url);
      }).catch(() => { if (!disposed && current()) previewStatus.textContent = sourceStatus.textContent = "Capture unavailable"; });
    } catch { previewStatus.textContent = sourceStatus.textContent = "Capture unavailable"; }
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true; controller.dispose(); abort.abort(); observer.disconnect();
    if (drag && divider.hasPointerCapture(drag.id)) divider.releasePointerCapture(drag.id);
    viewport.dispose(); timeline.dispose();
    shot.removeAttribute("src");
    if (url) win.URL.revokeObjectURL(url);
    shell.remove();
  };
  return Object.assign(dispose, {
    begin: () => controller.begin(),
    refresh(next, desired) {
      const previous = controller.snapshot().selection;
      projection = next;
      const result = controller.refresh(next, desired);
      if (decoded) controller.capture(url);
      if (result && desired?.kind !== "transition" && desired?.id && desired.id !== previous?.id) viewport.revealSelection();
      return result;
    },
    resume(reason) {
      controller.resume(reason);
      if (decoded) controller.capture(url);
    },
  });
}
