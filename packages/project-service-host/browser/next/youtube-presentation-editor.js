import { mountYouTubeViewport } from "./youtube-viewport.js";
import { mountYoutubeTimeline } from "./youtube-timeline.js";
import { validateTimeline, wordAction } from "./youtube-timeline-model.js";
import { appliedInspectorWidth, preferredInspectorWidth, selectionFromViewport,
  selectionFromTimeline, viewportSelection } from "./youtube-presentation-model.js";

const cropRect = crop => ({ ...crop, height: crop.width * 9 / 16 });
const labelFor = (items, id) => items?.find(item => item.id === id);
const WIDTH_KEY = "vera.next.youtubePresentation.inspectorWidth";
const MIN_CANVAS = 300;
const DIVIDER = 8;

// One session owns both snapshots. This is a read-only projection of the
// acknowledged placement, not a second document model or playback clock.
export function createPresentationEditorController({ projection, current, publish, intent, close, preferred }) {
  const saved = projection.saved;
  const timeline = validateTimeline(projection.timeline);
  const ready = projection.resolution?.status === "ready" ? projection.resolution : null;
  let imageSrc = null, selection = null, pending = null, gesture = null, disposed = false;
  let width = preferredInspectorWidth(preferred);
  const active = () => !disposed && current();
  const editable = () => !!(saved?.enabled && ready && timeline && imageSrc);
  const snapshot = () => {
    const frames = (imageSrc ? saved?.frames ?? [] : []).map(frame => {
      const label = labelFor(ready?.frames, frame.id);
      return { id: frame.id, rect: cropRect(frame.crop), label: label?.label, inactive: label ? label.status === "inactive" : undefined, trimStatus: label?.status };
    });
    const highlights = (imageSrc ? saved?.groups ?? [] : []).flatMap(group => {
      const label = labelFor(ready?.groups, group.id);
      return group.boxes.map(box => ({ id: box.id, rect: box, label: label?.label, inactive: label ? label.status === "inactive" : undefined, trimStatus: label?.status }));
    });
    const item = selection?.kind === "camera" ? saved.frames.find(frame => frame.id === selection.id)
      : selection?.kind === "highlight" ? saved.groups.find(group => group.id === selection.id) : null;
    return {
      selection, item, pending, preferredWidth: width,
      selectedLabel: selection && labelFor(selection.kind === "camera" ? ready?.frames : ready?.groups, selection.id),
      viewport: { pageWidth: projection.pageWidth, pageHeight: projection.pageHeight, imageSrc,
        sourceId: imageSrc ? saved.capture.rasterDigest : undefined, frames, highlights,
        ...viewportSelection(selection, saved), liveRect: imageSrc && projection.staticPreview ? cropRect(projection.staticPreview.crop) : null,
        editable: editable(), mode: "select" },
      timeline: timeline ? { ...timeline, sourceTimeSeconds: null, playing: false, clockAvailable: false,
        editable: editable(), selected: selection && { kind: selection.kind, id: selection.id } } : null,
    };
  };
  const change = () => { if (active()) publish(snapshot()); };
  const emit = value => { if (active()) intent({ identity: projection.identity, ...value }); };
  const cancel = () => {
    if (pending) emit({ type: "cancel-add", kind: pending.kind, anchor: pending.anchor });
    if (gesture) emit({ type: "geometry", selection: gesture.target, sample: { ...gesture.sample, phase: "cancel" } });
    pending = null; gesture = null;
  };
  const select = next => {
    if (!active() || !saved?.enabled || !imageSrc || !next) return;
    cancel(); selection = next; change();
  };
  return {
    snapshot,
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
          gesture = { pointerId: sample.pointerId, target, sample };
        }
        if (!gesture || gesture.pointerId !== sample.pointerId || !target ||
            target.kind !== gesture.target.kind || target.id !== gesture.target.id || target.boxId !== gesture.target.boxId) return;
        gesture.sample = sample;
        const targetAtStart = gesture.target;
        if (sample.phase === "end" || sample.phase === "cancel") gesture = null;
        emit({ type: "geometry", selection: targetAtStart, sample });
      },
    },
    timelineCallbacks: {
      // Transport requires the later genuine composite clock (#1522).
      onSeek() {}, onPlay() {}, onPause() {},
      onSelect(hit) { select(selectionFromTimeline(hit, selection, saved)); },
      onAdd({ kind, wordId }) {
        if (!active() || !wordAction(timeline, wordId, kind, editable()) || projection.timing.status !== "word") return;
        const ordinal = projection.timing.sourceBasis.holds.findIndex(hold => hold.ref.tokenId === wordId);
        const hold = projection.timing.sourceBasis.holds[ordinal];
        if (!hold || hold.text !== timeline.words.find(word => word.id === wordId)?.text) return;
        cancel();
        pending = { kind, anchor: { ref: { ...hold.ref }, text: hold.text, ordinal } };
        selection = null; change(); emit({ type: "add", ...pending });
      },
    },
    cancel() { if (active()) { cancel(); change(); } },
    resize(available) { return appliedInspectorWidth(width, available, MIN_CANVAS, DIVIDER); },
    setWidth(value) { if (active()) width = preferredInspectorWidth(value); return width; },
    done() { if (!active()) return; cancel(); disposed = true; close(); },
    dispose() { disposed = true; pending = gesture = null; },
  };
}

// Position within the script workspace, not over or in the existing Library.
export function mountYouTubePresentationEditor({ frame, card, projection, current, onDone }) {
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
  const timelineMount = make("div", "yt-editor__timeline", shell);
  let preferred;
  try { const stored = win.localStorage.getItem(WIDTH_KEY); preferred = stored === null ? undefined : Number(stored); } catch { /* UI only */ }
  let viewport, timeline, url, disposed = false, drag = null;
  const controller = createPresentationEditorController({ projection, current: () => !disposed && current(),
    preferred, close: onDone, publish: render,
    intent: detail => {
      // Downstream owners may consume this exact versioned intent; this shell
      // neither creates draft geometry nor reports a persisted change.
      shell.dispatchEvent(new win.CustomEvent("vera:youtube-presentation-intent", { bubbles: true, detail }));
    } });
  function render(state) {
    if (disposed) return;
    viewport?.update(state.viewport);
    sourceStatus.hidden = !!state.viewport.imageSrc;
    timeline?.update(state.timeline);
    details.replaceChildren();
    if (state.pending) {
      make("h3", "yt-editor__heading", details, state.pending.kind === "camera" ? "Add camera frame" : "Add highlight");
      make("p", "", details, 'Starting at “' + state.pending.anchor.text + '”.');
      make("p", "yt-editor__hint", details, "Creating and saving geometry is not available yet.");
      button(details, "Cancel", () => controller.cancel());
    } else if (state.item) {
      const item = state.item;
      make("h3", "yt-editor__heading", details, (state.selection.kind === "camera" ? "Camera frame" : "Highlight") +
        (state.selectedLabel ? " " + state.selectedLabel.label : ""));
      make("p", "", details, state.selectedLabel?.status ?? "Timing needs review");
      if (state.selectedLabel?.status === "inactive") {
        const laneItem = state.timeline?.[state.selection.kind === "camera" ? "holds" : "highlights"]
          ?.find(value => value.id === state.selection.id);
        make("p", "yt-editor__hint", details, laneItem && laneItem.startSeconds === laneItem.endSeconds
          ? "This highlight has no duration. Its boxes are kept; change its On or Off timing to give it a visible interval."
          : "Outside the current trim. Your work is kept and returns automatically when you extend the trim to include it.");
      } else if (state.selectedLabel?.status === "clipped") {
        make("p", "yt-editor__hint", details, "Shortened by the current trim. Extend the trim to restore the original timing automatically.");
      }
      if (state.selection.kind === "camera") {
        make("p", "", details, 'Hold: “' + item.first.text + '” – “' + item.last.text + '”');
        make("p", "", details, "Outgoing: " + item.outgoing);
        make("p", "", details, "Crop: " + item.crop.width + " × " + item.crop.width * 9 / 16);
      } else {
        make("p", "", details, 'On: “' + item.on.text + '”' + (item.off ? ' · Off: “' + item.off.text + '”' : " · Through end"));
        const box = item.boxes.find(value => value.id === state.selection.boxId);
        make("p", "", details, item.boxes.length + " boxes" + (box ? " · Selected: " + box.width + " × " + box.height : ""));
      }
      make("p", "yt-editor__hint", details, "Geometry and timing editing is not available yet.");
    } else {
      make("h3", "yt-editor__heading", details, "Presentation");
      make("p", "", details, projection.timeline ? "Choose a word to add a camera frame or highlight, or select an existing item."
        : "Verified word timing is unavailable. Saved work is kept.");
      if (!state.viewport.imageSrc) make("p", "yt-editor__hint", details, "An authorized page capture is required to edit.");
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
        if (disposed || !current()) return;
        if (shot.naturalWidth !== capture.width || shot.naturalHeight !== capture.height) throw new Error("Capture size changed");
        controller.capture(url);
        const crop = projection.staticPreview?.crop;
        if (!crop) { previewStatus.textContent = "Camera preview needs verified timing"; return; }
        shot.style.width = 100 * projection.pageWidth / crop.width + "%";
        shot.style.left = -100 * crop.x / crop.width + "%";
        shot.style.top = -100 * crop.y / (crop.width * 9 / 16) + "%";
        shot.hidden = false; previewStatus.hidden = true;
      }).catch(() => { if (!disposed && current()) previewStatus.textContent = sourceStatus.textContent = "Capture unavailable"; });
    } catch { previewStatus.textContent = sourceStatus.textContent = "Capture unavailable"; }
  }

  return () => {
    if (disposed) return;
    disposed = true; controller.dispose(); abort.abort(); observer.disconnect();
    if (drag && divider.hasPointerCapture(drag.id)) divider.releasePointerCapture(drag.id);
    viewport.dispose(); timeline.dispose();
    shot.removeAttribute("src");
    if (url) win.URL.revokeObjectURL(url);
    shell.remove();
  };
}
