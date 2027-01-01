import { mountYouTubeViewport } from "./youtube-viewport.js";
import { mountYoutubeTimeline, presetButton } from "./youtube-timeline.js";
import { normalizedSupport, transitionTrimStatus } from "./youtube-trim-projection.js";
import { overlaps, validateTimeline, wordAction } from "./youtube-timeline-model.js";
import { appliedInspectorWidth, preferredInspectorWidth, selectionFromViewport,
  selectionFromTimeline, viewportSelection, reconcileSelection, cropResolution, timingPending, narrationEditorProjection } from "./youtube-presentation-model.js";

import { anchorAt, anchorIndex, drawHighlight, highlightGeometry, reviseHighlightBox, removeHighlight, highlightTiming, reviseHighlightTiming } from "./youtube-highlight-editor-model.js";
import { fadeSeconds } from "./youtube-highlight-timing.js";
import { drawBox } from "./youtube-highlight-box.js";
import { addCameraFrame, cameraLayout, changeCameraEdge, changeCameraTransition, cameraCropProposal, deleteCameraFrame } from "./youtube-camera-editor-model.js";

import { bounds } from "./youtube-camera-holds.js";

import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";

const cropRect = crop => ({ ...crop, height: crop.width * 9 / 16 });
const labelFor = (items, id) => items?.find(item => item.id === id);
const WIDTH_KEY = "vera.next.youtubePresentation.inspectorWidth";
const MIN_CANVAS = 300;
const DIVIDER = 8;

// One session owns the acknowledged projection, transient drafts and both surfaces.
// The shared writer owns persistence and history; no second document or clock.
export function createPresentationEditorController({ projection, current, publish, intent, close, leave = close, preferred, commit, history, historyAvailable = () => false, newId = () => crypto.randomUUID() }) {
  let saved, timeline, ready, edgeTimeline, acknowledgedProjection;
  const adopt = value => {
    acknowledgedProjection = value;
    projection = narrationEditorProjection(value); saved = projection.saved;
    timeline = validateTimeline(projection.timeline); edgeTimeline = undefined;
    ready = projection.resolution?.status === "ready" ? projection.resolution : null;
  };
  adopt(projection);
  let edgeGesture = null, cameraDraft = null, cameraGuides = null;
  let draft = null, transaction = null, locked = false, message = projection.notice ?? "";
  const base = () => projection.timing.status === "word" ? projection.timing.sourceBasis : null;
  let imageSrc = null, selection = null, pending = null, gesture = null, disposed = false;
  let width = preferredInspectorWidth(preferred);
  const active = () => !disposed && current();
  const editable = () => !!(saved?.enabled && ready && timeline && imageSrc && !transaction && !locked);
  // Bind handles to the full saved word witnesses, not support endpoints.
  const timelineWithEdges = () => {
    if (!timeline || !base() || !commit || !saved?.enabled) return timeline;
    if (edgeTimeline) return edgeTimeline;
    const holds = base().holds;
    if (holds.length !== timeline.words.length || timeline.words.some((word, i) =>
      word.id !== holds[i].ref.tokenId || word.text !== holds[i].text)) return timeline;
    const words = timeline.words.map((word, i) => ({ ...word,
      onsetSeconds: holds[i].playerOnset.numerator / holds[i].playerOnset.denominator }));
    const highlights = saved.groups.flatMap(group => {
      const timing = highlightTiming(base(), group);
      if (!timing) return [];
      const edges = { startWordId: words[timing.start].id, endWordId: timing.end === null ? null : words[timing.end].id, fadeOutSeconds: fadeSeconds(group, "fadeOut") };
      const existing = timeline.highlights.find(item => item.id === group.id);
      if (existing) return [{ ...existing, edges }];
      return []; // The host projection supplies the zero-duration marker when present.
    });
    return edgeTimeline = { ...timeline, words, highlights };
  };
  const snapshot = () => {
    const edgeModel = timelineWithEdges();
    const highlightDraft = edgeGesture?.proposal;
    const draftHighlights = highlightDraft && edgeModel ? edgeModel.highlights.map(item => {
      if (item.id !== edgeGesture.id) return item;
      const group = highlightDraft.groups.find(g => g.id === item.id);
      const timing = highlightTiming(base(), group);
      const on = edgeModel.words[timing.start].onsetSeconds;
      const off = timing.end === null ? Infinity : edgeModel.words[timing.end].onsetSeconds;
      const end = off === on ? on : off + fadeSeconds(group, "fadeOut");
      const startSeconds = Math.max(edgeModel.footage.startSeconds, on);
      const endSeconds = Math.min(edgeModel.footage.endSeconds, end);
      return { ...item, startSeconds, endSeconds, status: normalizedSupport(on, end, edgeModel.use).status,
        edges: { ...item.edges, startWordId: edgeModel.words[timing.start].id,
          endWordId: timing.end === null ? null : edgeModel.words[timing.end].id } };
    }) : edgeModel?.highlights;
    const displayedFrames = edgeGesture?.frames ?? cameraDraft ?? saved?.frames ?? [];
    const layout = base() && saved && timeline && ready ? cameraLayout({ ...saved, frames: displayedFrames }, base()) : null;
    const holds = layout?.holds.map(h => {
      const label = labelFor(ready?.frames, h.id);
      const startSeconds = timeline.words[h.start].startSeconds, endSeconds = timeline.words[h.end].endSeconds;
      const status = edgeGesture?.frames ? (!overlaps({ startSeconds, endSeconds }, timeline.use) ? "inactive" :
        startSeconds < timeline.use.startSeconds || endSeconds > timeline.use.endSeconds ? "clipped" : "active") : label?.status;
      return { id: h.id, label: label?.label, startSeconds, endSeconds, status };
    }) ?? timeline?.holds;
    const pair = selection?.kind === "transition" ? layout?.pairs.find(p => p.from === selection.from && p.to === selection.to)
      : selection?.kind === "camera" ? layout?.pairs.find(p => p.to === selection.id) ??
        layout?.pairs.find(p => p.from === selection.id) : null;
    const edgeControls = [];
    const ordered = layout?.holds.slice().sort((a,b) => a.start-b.start) ?? [];
    function edgeControl(id, edge) {
      const i = ordered.findIndex(h => h.id === id);
      if (i < 0) return;
      if ((edge === "start" && i === 0) || (edge === "end" && i === ordered.length-1)) return;
      const h = ordered[i], [min, ordinaryMax] = bounds(ordered[i-1], h, ordered[i+1], timeline.words.length)[edge];
      const max = edge === "start" && i === ordered.length-1 ? timeline.words.length-1 : ordinaryMax;
      edgeControls.push({ id, edge, position: h[edge], min, max, label: labelFor(ready?.frames,id)?.label,
        word: timeline.words[h[edge]].text });
    }
    if (selection?.kind === "camera") { edgeControl(selection.id, "start"); edgeControl(selection.id, "end"); }
    else if (pair) { edgeControl(pair.from, "end"); edgeControl(pair.to, "start"); }
    const earlier = pair && holds.find(h => h.id === pair.from), later = pair && holds.find(h => h.id === pair.to);
    const transition = pair ? { ...pair, fromLabel: earlier.label, toLabel: later.label,
      status: transitionTrimStatus(earlier, later, timeline.use),
      duration: pair.canMove ? later.startSeconds - earlier.endSeconds : 0 } : null;
    const frames = (imageSrc ? displayedFrames : []).map(frame => {
      const label = labelFor(ready?.frames, frame.id);
      const hold = holds?.find(h => h.id === frame.id);
      const status = hold?.status ?? label?.status;
      return { id: frame.id, rect: cropRect(frame.crop), label: label?.label, inactive: status === undefined ? undefined : status === "inactive", trimStatus: status };
    });
    const highlights = (imageSrc ? saved?.groups ?? [] : []).flatMap(group => {
      const label = labelFor(ready?.groups, group.id);
      return group.boxes.map(box => ({ id: box.id, rect: box, label: label?.label, inactive: label ? label.status === "inactive" : undefined, trimStatus: label?.status }));
    });
    const item = selection?.kind === "camera" ? displayedFrames.find(frame => frame.id === selection.id)
      : selection?.kind === "highlight" ? saved.groups.find(group => group.id === selection.id) : null;
    let selectedLabel = selection && selection.kind !== "transition"
      ? labelFor(selection.kind === "camera" ? ready?.frames : ready?.groups, selection.id) : null;
    if (selection?.kind === "camera" && selectedLabel && edgeGesture?.frames) {
      const hold = holds.find(h => h.id === selection.id);
      selectedLabel = { ...selectedLabel, status: hold.status };
    }
    const liveRect = imageSrc && (selection?.kind === "camera" && item ? cropRect(item.crop) : projection.staticPreview ? cropRect(projection.staticPreview.crop) : null);
    const sourceResolution = cropResolution(liveRect, projection.pageWidth, projection.pageHeight,
      projection.capture, projection.outputRaster);
    return {
      articlePreviewInput: (projection.kind === "article" || projection.narrationClock) && ready && imageSrc && !locked ? ready.input : null,
      narrationReviewIds: saved?.narrationReviewIds ?? [],
      selection, item, pending, transition, framings: projection.framings ?? [],
      matchFramings: projection.kind === "article" ? projection.matchFramings ?? [] : [],
      researchHighlights: projection.kind === "article" ? projection.savedHighlights ?? [] : [],
      edgeControls, preferredWidth: width, busy: !!transaction, locked, message,
      cropResolution: sourceResolution,
      canUndo: editable() && historyAvailable("undo"), canRedo: editable() && historyAvailable("redo"),
      selectedLabel,
      viewport: { pageWidth: projection.pageWidth, pageHeight: projection.pageHeight, imageSrc,
        sourceId: imageSrc ? saved.capture.rasterDigest : undefined, frames, highlights, draftRect: draft,
        cameraGuideX: cameraGuides?.guideX ?? null, cameraGuideY: cameraGuides?.guideY ?? null,
        ...viewportSelection(selection, saved), liveRect,
        editable: editable(), mode: pending?.kind === "highlight" && commit ? "draw" : "select" },
      timeline: timeline ? { ...edgeModel, highlights: draftHighlights, holds, pairs: layout?.pairs, sourceTimeSeconds: null, playing: false, clockAvailable: false,
        framings: imageSrc && commit && projection.framings?.length ? { src: imageSrc, choices: projection.framings } : null,
        editable: editable(), selected: selection?.kind === "transition" ? selection : selection && { kind: selection.kind, id: selection.id } } : null,
    };
  };
  const presetFor = key => projection.framings?.find(preset => preset.key === key && preset.crop);
  const change = () => { if (active()) publish(snapshot()); };
  const emit = value => { if (active()) intent({ identity: projection.identity, ...value }); };
  const cancel = () => {
    if (pending?.anchor && (pending.kind === "camera" || !commit)) emit({ type: "cancel-add", kind: pending.kind, anchor: pending.anchor });
    if (gesture?.target && !commit) emit({ type: "geometry", selection: gesture.target, sample: { ...gesture.sample, phase: "cancel" } });
    pending = gesture = draft = edgeGesture = cameraDraft = cameraGuides = null;
  };
  const select = next => {
    if (!active() || transaction || locked || !saved?.enabled || !imageSrc || !next) return;
    cancel(); selection = next; change();
  };
  const sameTarget = (a, b) => a && b && a.kind === b.kind && a.id === b.id && a.boxId === b.boxId;
  async function transact(action, nextSelection, expectedAuthored) {
    if (!active() || !editable()) return;
    const token = {};
    const before = acknowledgedProjection;
    transaction = token; pending = gesture = draft = edgeGesture = cameraDraft = cameraGuides = null; message = ""; change();
    let result;
    try { result = await action(before); } catch { result = { ok: false, message: "Presentation save could not be confirmed. Reopen this footage." }; }
    if (!active() || transaction !== token) return;
    transaction = null;
    const next = result?.projection;
    const editorNext = next && narrationEditorProjection(next);
    const i = before.identity, j = next?.identity;
    const ownerKeys = ["projectId", "documentId", "rowId", "payloadId", "placementId", "researchProjectId", "clipId", "clipVersion"];
    if (!result?.ok || !next?.saved?.enabled || !j || !ownerKeys.every(k => i[k] === j[k]) ||
        j.revision !== i.revision + 1 || j.rowEditRevision !== i.rowEditRevision + 1 ||
        next.captureStatus !== "ready" || !next.capture || !same(next.capture.pin, before.capture?.pin) ||
        !same(next.saved.capture, saved.capture) || !same(next.saved.template, saved.template) ||
        next.pageWidth !== before.pageWidth || next.pageHeight !== before.pageHeight ||
        next.capture.width !== before.capture?.width || next.capture.height !== before.capture?.height ||
        editorNext.resolution?.status !== "ready" || !validateTimeline(next.timeline) ||
        (expectedAuthored && (!same(editorNext.saved.groups, expectedAuthored.groups) || !same(editorNext.saved.frames, expectedAuthored.frames)))) {
      locked = true;
      message = result?.message || "Presentation changed or refresh failed. Reopen this footage.";
      change(); return;
    }
    const previous = saved;
    adopt(next);
    message = projection.notice ?? "";
    selection = reconcileSelection(nextSelection, saved);
    if (!expectedAuthored && !selection) {
      const restoredFrame = saved.frames.find(frame => !previous.frames.some(old => old.id === frame.id));
      if (restoredFrame) selection = reconcileSelection({ kind: "camera", id: restoredFrame.id }, saved);
      const restored = saved.groups.find(group => !previous.groups.some(old => old.id === group.id));
      if (restored && !selection) selection = reconcileSelection({ kind: "highlight", id: restored.id }, saved);
    }
    change();
  }
  const save = (proposal, label) => {
    if (proposal && commit && !same(proposal.groups, saved.groups)) void transact(before => commit(before, saved.frames, proposal.groups, label),
      proposal.selection, { frames: saved.frames, groups: proposal.groups });
  };
  const saveCamera = (frames, label, desired = selection) => {
    if (frames && commit && !same(frames, saved.frames))
      void transact(before => commit(before, frames, saved.groups, label), desired,
        { frames, groups: saved.groups });
  };
  const timingEdit = (groupId, action) => {
    if (!active() || !editable() || !commit || pending || gesture || edgeGesture ||
        selection?.kind !== "highlight" || selection.id !== groupId || !base()) return;
    save(reviseHighlightTiming(saved, base(), groupId, action, selection.boxId), "Edit highlight timing");
  };
  return {
    snapshot,
    setEdge(id, edge, position) {
      if (!active() || !editable() || !commit || !base() || !Number.isSafeInteger(position) || gesture || edgeGesture ||
          !snapshot().edgeControls.some(c => c.id === id && c.edge === edge)) return;
      cancel();
      saveCamera(changeCameraEdge(saved, base(), id, edge, position), "Change camera hold");
    },
    setTransition(outgoing) {
      if (!active() || !editable() || !commit || !base() || gesture || edgeGesture) return;
      const pair = snapshot().transition;
      if (!pair) return;
      cancel();
      saveCamera(changeCameraTransition(saved, base(), pair.from, pair.to, outgoing), "Change camera transition");
    },
    /** Swap the selected frame's framing, or put an adjusted one back. */
    setPreset(key) {
      const preset = presetFor(key);
      if (!preset || !active() || !editable() || !commit || selection?.kind !== "camera") return;
      cancel();
      saveCamera(structuredClone(saved.frames).map(frame => {
        if (frame.id !== selection.id) return frame;
        if (projection.kind === "article") { delete frame.matchedGroupIds; delete frame.automatic; }
        return { ...frame, crop: { ...preset.crop }, preset: key };
      }), "Change framing");
    },
    matchFraming(id) {
      if (projection.kind !== "article" || !active() || !editable() || !commit || selection?.kind !== "camera") return;
      const match = projection.matchFramings?.find(item => item.id === id);
      if (!match?.crop || !match.groupIds.length) return;
      cancel();
      saveCamera(structuredClone(saved.frames).map(frame => {
        if (frame.id !== selection.id) return frame;
        delete frame.preset; delete frame.automatic;
        return { ...frame, crop: { ...match.crop }, matchedGroupIds: [...match.groupIds] };
      }), "Match framing to " + match.label.toLowerCase());
    },
    importHighlight(id) {
      if (projection.kind !== "article" || !active() || !editable() || !commit ||
          pending?.kind !== "highlight" || !pending.anchor || !base()) return;
      const source = projection.savedHighlights?.find(group => group.id === id);
      if (!source?.boxes?.length || source.boxes.length > 100 || saved.groups.length >= 500 ||
          saved.groups.reduce((total, group) => total + group.boxes.length, source.boxes.length) > 2000 ||
          anchorIndex(base(), pending.anchor) === null) return;
      const group = { id: newId(), on: structuredClone(pending.anchor), fadeInSeconds: .3, fadeOutSeconds: .3,
        boxes: source.boxes.map(box => ({ ...box, id: newId() })) };
      save({ groups: [...saved.groups, group], selection: { kind: "highlight", id: group.id, boxId: group.boxes[0].id } },
        "Add saved Research highlight");
    },
    repairNarrationCue(id, firstOrdinal, lastOrdinal) {
      if (!active() || !editable() || !commit || !saved.narrationReviewIds?.includes(id)) return;
      const first = anchorAt(base(), firstOrdinal);
      const last = lastOrdinal === null ? null : anchorAt(base(), lastOrdinal);
      if (!first || (lastOrdinal !== null && (!last || last.ordinal < first.ordinal))) return;
      const frame = saved.frames.find(item => item.id === id);
      const group = saved.groups.find(item => item.id === id);
      if (frame && last) {
        if (cameraLayout(saved, base()).holds.some(hold => hold.id !== id && hold.start <= last.ordinal && hold.end >= first.ordinal)) return;
        saveCamera(saved.frames.map(item => item.id === id ? { ...item, first, last } : item), "Repair camera timing");
      } else if (group && (!last || last.ordinal > first.ordinal)) {
        save({ groups: saved.groups.map(item => {
          if (item.id !== id) return item;
          const { off: _off, ...rest } = item;
          return { ...rest, on: first, ...(last && { off: last }) };
        }), selection }, "Repair highlight timing");
      }
    },
    deleteCamera() {
      if (selection?.kind === "camera" && editable() && active()) {
        cancel();
        saveCamera(deleteCameraFrame(saved, selection.id), "Delete camera frame", null);
      }
    },
    capture(src) {
      if (!active() || transaction || locked || projection.captureStatus !== "ready" || !projection.capture || !saved?.enabled) return;
      if (src !== imageSrc) cancel();
      imageSrc = src; change();
    },
    viewportCallbacks: {
      onSelect(hit) { select(selectionFromViewport(hit, saved)); },
      onEditIntent(sample) {
        if (!active() || !editable()) return;
        const target = selectionFromViewport(sample.hit, saved);
        if (sample.phase === "start") {
          if (gesture || edgeGesture) return;
          if (!sample.hit && pending?.kind === "highlight" && commit) {
            gesture = { pointerId: sample.pointerId, draw: pending.draw ?? { kind: "new", anchor: pending.anchor }, sample };
          } else {
            if (saved.narrationReviewIds?.includes(target?.id) || !sameTarget(target, selection) || sample.hit.role === "badge" || pending?.kind === "highlight") return;
            gesture = { pointerId: sample.pointerId, target, sample, role: sample.hit.role };
          }
        }
        const g = gesture;
        if (!g || g.pointerId !== sample.pointerId ||
            (g.draw ? sample.hit !== null : !sameTarget(target, g.target) || sample.hit.role !== g.role)) return;
        sample = { ...sample, start: g.sample.start, startScreen: g.sample.startScreen };
        g.sample = sample;
        const terminal = sample.phase === "end" || sample.phase === "cancel";
        if (terminal) gesture = null;
        if (!commit) {
          emit({ type: "geometry", selection: g.target, sample }); return;
        }
        // Bounds belong to the acknowledged projection for local proposals, not
        // to the public viewport gesture intent or its cancellation sample.
        sample = { ...sample, pageWidth: projection.pageWidth, pageHeight: projection.pageHeight,
          maxCameraWidth: projection.maxCameraWidth };
        if (g.target?.kind === "camera") {
          const { frames, ...guides } = sample.phase === "cancel" ? { frames: null } :
            cameraCropProposal(saved, g.target.id, { ...sample, videoCenterY: projection.videoCenterY });
          cameraDraft = terminal ? null : frames;
          cameraGuides = terminal ? null : guides;
          if (sample.phase === "end" && frames && !same(frames, saved.frames)) { saveCamera(frames, "Change camera crop"); return; }
          change(); return;
        }
        const corner = g.role === "body" ? undefined : g.role;
        draft = terminal ? null : g.draw ? drawBox(sample)
          : highlightGeometry(saved, g.target.id, g.target.boxId, sample, corner);
        if (sample.phase === "end") {
          const proposal = g.draw ? drawHighlight(saved, base(), g.draw, sample, newId(), g.draw.kind === "new" ? newId() : undefined)
            : reviseHighlightBox(saved, g.target.id, g.target.boxId, sample, corner);
          if (proposal) { save(proposal, g.draw ? "Draw highlight box" : "Edit highlight box"); return; }
        }
        change();
      },
    },
    timelineCallbacks: {
      // The mount supplies an estimated article-only transport; YouTube
      // still requires its genuine composite clock (#1522).
      onSeek() {}, onPlay() {}, onPause() {},
      onSelect(hit) { select(selectionFromTimeline(hit, selection, saved)); },
      onHoldEdge(sample) {
        if (!active() || !editable() || !commit || !base() || !Number.isSafeInteger(sample.position) ||
            !["start","end"].includes(sample.edge)) return;
        if (sample.phase === "start") {
          if (gesture || edgeGesture || selection?.kind !== "camera" || selection.id !== sample.id ||
              !snapshot().edgeControls.some(c => c.id === sample.id && c.edge === sample.edge)) return;
          edgeGesture = { kind: "camera", id: sample.id, edge: sample.edge, pointerId: sample.pointerId };
          return;
        }
        if (edgeGesture?.kind !== "camera" || edgeGesture.id !== sample.id || edgeGesture.edge !== sample.edge ||
            edgeGesture.pointerId !== sample.pointerId) return;
        if (sample.phase === "cancel") { edgeGesture = null; change(); return; }
        const candidate = changeCameraEdge(saved, base(), sample.id, sample.edge, sample.position);
        if (sample.phase === "end") {
          edgeGesture = null; saveCamera(candidate, "Change camera hold"); change();
        } else if (sample.phase === "move") { edgeGesture.frames = candidate; change(); }
      },
      onHighlightEdge({ id, edge, wordId, phase, pointerId }) {
        if (!active() || !editable() || !commit || !["start", "end"].includes(edge) ||
            !base() || pending || gesture || selection?.kind !== "highlight" || selection.id !== id) return;
        if (phase === "start") {
          if (edgeGesture || !Number.isSafeInteger(pointerId) ||
              !timelineWithEdges()?.highlights.some(h => h.id === id && h.edges)) return;
          edgeGesture = { kind: "highlight", id, edge, pointerId };
          return;
        }
        if (phase !== undefined && (edgeGesture?.kind !== "highlight" || edgeGesture.id !== id ||
            edgeGesture.edge !== edge || edgeGesture.pointerId !== pointerId)) return;
        if (phase === "cancel") { edgeGesture = null; change(); return; }
        if (phase !== undefined && phase !== "move" && phase !== "end") return;
        let action = null;
        if (wordId === null && edge === "end") action = { kind: "end", target: "beyond" };
        else {
          const ordinal = base().holds.findIndex(hold => hold.ref.tokenId === wordId);
          const anchor = anchorAt(base(), ordinal);
          if (anchor && anchorIndex(base(), anchor) === ordinal &&
              timeline?.words[ordinal]?.id === wordId && timeline.words[ordinal].text === anchor.text)
            action = { kind: edge, target: ordinal };
        }
        if (phase === undefined) { if (action) timingEdit(id, action); return; }
        const proposal = action && reviseHighlightTiming(saved, base(), id, action, selection.boxId);
        if (phase === "move") { edgeGesture.proposal = proposal; change(); }
        else { edgeGesture = null; save(proposal, "Edit highlight timing"); change(); }
      },
      onAdd({ kind, wordId, preset }) {
        if (!active() || !wordAction(timeline, wordId, kind, editable()) || projection.timing.status !== "word") return;
        const ordinal = base().holds.findIndex(hold => hold.ref.tokenId === wordId);
        const anchor = anchorAt(base(), ordinal);
        if (!anchor || anchor.text !== timeline.words.find(word => word.id === wordId)?.text) return;
        cancel();
        if (kind === "camera" && commit) {
          const id = newId();
          saveCamera(addCameraFrame(projection, wordId, id, presetFor(preset)), "Add camera frame", { kind: "camera", id });
          return;
        }
        pending = { kind, anchor };
        selection = null; change();
        if (kind === "camera" || !commit) emit({ type: "add", ...pending });
      },
    },
    timingEdit,
    addBox() {
      if (!active() || !editable() || !commit || selection?.kind !== "highlight") return;
      cancel(); pending = { kind: "highlight", draw: { kind: "existing", id: selection.id } }; change();
    },
    remove(boxOnly) {
      if (!active() || !editable() || !commit || selection?.kind !== "highlight") return;
      const group = saved.groups.find(g => g.id === selection.id);
      if (!group) return;
      save(removeHighlight(saved, group.id, boxOnly ? selection.boxId : undefined),
        boxOnly && group.boxes.length > 1 ? "Remove highlight box" : "Delete highlight");
    },
    history(direction) {
      if (!history || !editable() || !historyAvailable(direction)) return;
      cancel(); void transact(before => history(before, direction), selection);
    },
    cancel() { if (active() && !transaction) { cancel(); change(); } },
    hasDraft() { return !!(pending || gesture || edgeGesture); },
    resize(available) { return appliedInspectorWidth(width, available, MIN_CANVAS, DIVIDER); },
    setWidth(value) { if (active()) width = preferredInspectorWidth(value); return width; },
    done() { if (!active() || transaction) return; cancel(); disposed = true; close(); },
    /** Escape: close without finishing. Edits already made stay saved. */
    leave() { if (!active() || transaction) return; cancel(); disposed = true; leave(); },
    dispose() { disposed = true; transaction = pending = gesture = draft = edgeGesture = cameraDraft = cameraGuides = null; },
  };
}

// Position within the script workspace, not over or in the existing Library.
// The article card passes its own estimated preview, so this editor never loads article code for YouTube.
export function mountYouTubePresentationEditor({ frame, card, projection, current, onDone, onLeave = onDone, commit, history, historyAvailable, articlePreview }) {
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
  const article = projection.kind === "article";
  const narration = !!projection.narrationClock;
  const playback = article || narration;
  shell.setAttribute("aria-label", article ? "Page presentation editor" : "YouTube presentation editor");
  shell.setAttribute("role", "dialog");
  const header = make("header", "yt-editor__header", shell);
  const title = make("div", "yt-editor__identity", header);
  make("h2", "yt-editor__title", title, article ? "Page presentation" : "YouTube presentation");
  make("p", "yt-editor__clip", title, card.title);
  const actions = make("div", "yt-editor__actions", header);
  const undo = button(actions, "Undo", () => controller.history("undo"));
  const redo = button(actions, "Redo", () => controller.history("redo"));
  const done = button(actions, "Done", () => controller.done());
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
  const transitionDetails = make("section", "yt-editor__transition", inspector);
  transitionDetails.setAttribute("aria-label", "Camera transition");
  transitionDetails.hidden = true;
  const compact = win.matchMedia("(max-width: 1100px)");
  const compactFramings = make("div", "yt-editor__compact-framings", inspector);
  make("h3", "yt-editor__heading", inspector, "Preview");
  const preview = make("div", "yt-editor__preview", inspector);
  const shot = make("img", "yt-editor__shot", preview); shot.alt = "Static audience camera view"; shot.hidden = true;
  const composite = playback ? make("canvas", "yt-editor__article-composite", preview) : null;
  if (composite) {
    composite.width = 960; composite.height = 540; composite.hidden = true;
    composite.setAttribute("aria-label", article ? "Estimated article camera and highlight preview" : "Narration camera and highlight preview");
  }
  const compositeContext = composite?.getContext("2d");
  const previewStatus = make("p", "yt-editor__preview-status", preview, "Capture unavailable");
  previewStatus.setAttribute("role", "status");
  make("p", "yt-editor__hint", inspector, article ? "Estimated narration timing · silent preview" : narration ?
    (projection.narrationClock.plan?.timing === "measured" ? "Measured narration timing" : "Estimated narration timing") + " · silent page preview" : "Static camera preview · playback not available");
  const cropWarning = make("p", "yt-editor__crop-warning", inspector);
  cropWarning.setAttribute("role", "status");
  cropWarning.setAttribute("aria-label", "Crop softness warning");
  const saveStatus = make("p", "yt-editor__hint", inspector);
  saveStatus.setAttribute("role", "status");
  const details = make("section", "yt-editor__details", inspector);
  details.setAttribute("aria-label", "Presentation inspector");
  details.tabIndex = -1;
  const timelineMount = make("div", "yt-editor__timeline", shell);
  let preferred;
  try { const stored = win.localStorage.getItem(WIDTH_KEY); preferred = stored === null ? undefined : Number(stored); } catch { /* UI only */ }
  let viewport, timeline, url, disposed = false, drag = null;
  const waiting = !article && timingPending(projection);
  let clock = null, clockInput = null, clockState = null, raf = null;
  const haltPreview = () => {
    if (raf !== null) win.cancelAnimationFrame(raf);
    raf = null; clock?.pause();
  };
  function clockAvailable() {
    return !!(playback && clock && clockInput && clockState?.timeline && clockState.viewport.imageSrc &&
      !clockState.busy && !clockState.locked && !clockState.pending && compositeContext && current() && !disposed);
  }
  function updateTimeline() {
    if (!clockState) return;
    const model = clockState.timeline;
    const available = clockAvailable();
    timeline?.update(model && { ...model, clockAvailable: available,
      sourceTimeSeconds: available ? clock.time : null, playing: available && clock.playing });
  }
  function paintTransport() {
    if (!clockAvailable()) return;
    articlePreview.paint(compositeContext, shot, narration ? { ...clockInput, page: { width: projection.pageWidth, height: projection.pageHeight } } : clockInput, clock.time, composite.width, composite.height);
    composite.hidden = false; shot.hidden = true; previewStatus.hidden = true;
    updateTimeline();
  }
  function tick(at) {
    raf = null;
    if (!clockAvailable()) { haltPreview(); return; }
    clock.advance(at); paintTransport();
    if (clock.playing && clockAvailable()) raf = win.requestAnimationFrame(tick);
  }
  const transport = {
    onSeek(value) { if (clockAvailable()) { haltPreview(); clock.seek(value); paintTransport(); } },
    onPlay(start, end) {
      if (!clockAvailable()) return;
      haltPreview(); clock.play(start, end); paintTransport();
      if (clock.playing) raf = win.requestAnimationFrame(tick);
    },
    onPause() { haltPreview(); if (clockAvailable()) paintTransport(); },
  };
  const controller = createPresentationEditorController({ projection, current: () => !disposed && current(),
    preferred, close: onDone, leave: onLeave, publish: render, commit, history, historyAvailable,
    intent: detail => {
      // Camera editing retains the exact versioned intent boundary.
      shell.dispatchEvent(new win.CustomEvent("vera:youtube-presentation-intent", { bubbles: true, detail }));
    } });
  let lastSelectedCamera = null, lastTransitionSelection = null, revealFraming = false;
  // Picking a framing brings its frame into view, even when it was already there.
  const pickFraming = key => {
    revealFraming = true;
    controller.setPreset(key);
    if (!controller.snapshot().busy) { revealFraming = false; viewport.revealSelection(); }
  };
  function render(state) {
    if (disposed) return;
    const heldFocus = shell.contains(doc.activeElement);
    shell.setAttribute("aria-busy", String(state.busy));
    viewport?.update(state.viewport);
    const selectedCamera = state.selection?.kind === "camera" ? state.selection.id : null;
    const showCamera = selectedCamera && selectedCamera !== lastSelectedCamera;
    if (selectedCamera && (showCamera || revealFraming && !state.busy)) viewport?.revealSelection();
    if (!state.busy) revealFraming = false;
    lastSelectedCamera = selectedCamera;
    sourceStatus.hidden = !!state.viewport.imageSrc;
    // An authoring change pauses playback and restores the editable crop.
    haltPreview();
    clockState = state;
    if (clockInput !== state.articlePreviewInput) {
      clockInput = state.articlePreviewInput;
      clock = articlePreview?.createClock(clockInput?.use) ?? null;
    }
    if (composite) composite.hidden = true;
    updateTimeline();
    // The controller refuses these while saving. They stay focusable so keyboard undo remains inside the editor.
    for (const [node, blocked] of [[undo, !state.canUndo], [redo, !state.canRedo], [done, state.busy]])
      node.setAttribute("aria-disabled", String(blocked));
    saveStatus.textContent = state.busy ? "Saving presentation…" : state.message;
    saveStatus.hidden = !saveStatus.textContent;
    const crop = state.viewport.liveRect;
    if (state.viewport.imageSrc && crop) {
      shot.style.width = 100 * state.viewport.pageWidth / crop.width + "%";
      shot.style.left = -100 * crop.x / crop.width + "%";
      shot.style.top = -100 * crop.y / crop.height + "%";
      shot.hidden = false; previewStatus.hidden = true;
    } else if (article) { shot.hidden = true; previewStatus.hidden = false; }
    if (clockAvailable() && !state.selection) paintTransport();
    const quality = state.cropResolution;
    const warningText = quality?.warning
      ? `This crop may look soft at ${Math.round(quality.outputWidth)} × ${Math.round(quality.outputHeight)} output. The capture provides ${Math.round(quality.sourceWidth)} × ${Math.round(quality.sourceHeight)} pixels for this frame.`
      : "";
    if (cropWarning.textContent !== warningText) cropWarning.textContent = warningText;
    const inspectorFocused = inspector.contains(doc.activeElement);
    const focusedKey = inspectorFocused ? doc.activeElement.dataset.action : undefined;
    const inspectorTop = inspector.scrollTop;
    details.replaceChildren();
    compactFramings.replaceChildren();
    const pair = state.pending ? null : state.transition;
    const transitionSelection = pair ? JSON.stringify(state.selection) : null;
    const showTransition = transitionSelection !== null && transitionSelection !== lastTransitionSelection;
    lastTransitionSelection = transitionSelection;
    transitionDetails.replaceChildren();
    transitionDetails.hidden = !pair;
    if (pair) {
      make("h3", "yt-editor__heading", transitionDetails, (state.selection.kind === "camera" ? (pair.to === state.selection.id ? "Incoming " : "Outgoing ") : "Transition ") + pair.fromLabel + " → " + pair.toLabel);
      make("p", "", transitionDetails, pair.gap + " intervening words · " + pair.duration.toFixed(2) + " s");
      const choices = make("div", "yt-editor__transition-types", transitionDetails);
      for (const [type, label] of [["ease", "Eased"], ["linear", "Linear"], ["cut", "Cut"]]) {
        const choice = button(choices, label, () => {
          if (choice.getAttribute("aria-disabled") !== "true") controller.setTransition(type);
        });
        choice.dataset.action = "transition:" + pair.from + ":" + pair.to + ":" + type;
        choice.setAttribute("aria-pressed", String(pair.effective === type));
        // While saving, stay focusable so keyboard undo remains inside the editor.
        choice.disabled = !pair.canMove;
        choice.setAttribute("aria-disabled", String(!state.viewport.editable || !pair.canMove));
      }
      if (pair.status === "inactive") make("p", "yt-editor__hint", transitionDetails,
        "Inactive — outside the current trim. Both neighboring holds must overlap the trim for this transition to play. Your authored transition is kept.");
      if (!pair.canMove) make("p", "yt-editor__hint", transitionDetails, "Touching holds cut. Leave at least one word between them to enable moves.");
    }
    if (state.pending) {
      make("h3", "yt-editor__heading", details, state.pending.kind === "camera" ? "Add camera frame" : "Add highlight");
      if (state.pending.anchor) make("p", "", details, 'Starting at “' + state.pending.anchor.text + '”.');
      make("p", "yt-editor__hint", details, state.pending.kind === "highlight" && commit
        ? "Draw a box on the source page." : "Creating and saving geometry is not available yet.");
      if (article && state.pending.kind === "highlight" && projection.sourceTextStatus === "unavailable") {
        make("p", "yt-editor__hint", details, "Text selection is unavailable for this saved picture. You can still draw a highlight box.");
      }
      if (article && state.pending.kind === "highlight" && state.pending.anchor && state.researchHighlights.length) {
        make("h4", "yt-editor__heading", details, "Saved in Research");
        for (const group of state.researchHighlights) {
          const choice = button(details, group.name, () => controller.importHighlight(group.id));
          choice.disabled = !state.viewport.editable || group.boxes.length > 100;
        }
      }
      button(details, "Cancel", () => controller.cancel());
    } else if (state.selection?.kind === "transition" && state.transition) {
      // Connector controls are displayed above the preview.
    } else if (state.item) {
      const item = state.item;
      make("h3", "yt-editor__heading", details, (state.selection.kind === "camera" ? "Camera frame" : "Highlight") +
        (state.selectedLabel ? " " + state.selectedLabel.label : ""));
      if (state.selection.kind === "camera" && commit && state.viewport.imageSrc && state.framings.length) {
        const framings = compact.matches ? compactFramings : details;
        const chosen = state.framings.find(preset => preset.key === item.preset && preset.crop);
        const adjusted = chosen && !same(chosen.crop, item.crop);
        make("p", "yt-editor__framing", framings, "Framing" + (chosen ? " · " + chosen.name + (adjusted ? " (adjusted)" : "") : ""));
        const grid = make("div", "yt-presets", framings);
        const framing = (node, key, action) => {
          node.dataset.action = action;
          // While saving, stay focusable so keyboard undo remains inside the editor.
          node.setAttribute("aria-disabled", String(!state.viewport.editable));
          listen(node, "click", () => { if (node.getAttribute("aria-disabled") !== "true") pickFraming(key); });
        };
        for (const preset of state.framings) {
          const node = presetButton(doc, preset, state.viewport.imageSrc);
          grid.append(node);
          framing(node, preset.key, "preset:" + preset.key);
          node.setAttribute("aria-pressed", String(preset === chosen && !adjusted));
          node.disabled = !preset.crop;
        }
        const reason = state.framings.find(preset => preset.reason)?.reason;
        if (reason) make("p", "yt-editor__hint", framings, reason);
        if (adjusted) framing(button(framings, "Reset to " + chosen.name, () => {}), chosen.key, "reset-preset");
        if (article && state.matchFramings.length) {
          make("p", "yt-editor__framing", framings, "Set framing to match");
          for (const match of state.matchFramings) {
            const choice = button(framings, match.label, () => controller.matchFraming(match.id));
            choice.disabled = !state.viewport.editable || !match.crop;
            choice.dataset.action = "match:" + match.id;
          }
        }
      }
      if (!state.selectedLabel) make("p", "", details, "Timing needs review");
      if (state.narrationReviewIds.includes(item.id) && state.timeline?.words.length) {
        const edges = state.selection.kind === "camera" ? ["first", "last"] : ["on", ...(item.off ? ["off"] : [])];
        const controls = edges.map(edge => {
          const control = make("select", "yt-editor__button", details);
          control.setAttribute("aria-label", "Repair " + edge + " word");
          const placeholder = make("option", "", control, "Choose " + edge + " word");
          placeholder.value = ""; placeholder.disabled = true; placeholder.selected = true;
          state.timeline.words.forEach((word, index) => {
            const option = make("option", "", control, (index + 1) + " · " + word.text);
            option.value = String(index);
          });
          if (item[edge]?.ordinal >= 0) control.value = String(item[edge].ordinal);
          control.disabled = !state.viewport.editable;
          return control;
        });
        const repair = button(details, "Repair timing", () => {
          if (controls.some(control => control.value === "")) return;
          controller.repairNarrationCue(item.id, Number(controls[0].value), controls.length === 2 ? Number(controls[1].value) : null);
        });
        repair.disabled = !state.viewport.editable;
      }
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
        make("p", "", details, "Crop: " + Math.round(item.crop.width) + " × " + Math.round(item.crop.width * 9 / 16));
        if (commit) {
          const remove = button(details, "Delete camera frame", () => {
            if (remove.getAttribute("aria-disabled") !== "true") controller.deleteCamera();
          });
          remove.dataset.action = "delete:" + item.id;
          remove.setAttribute("aria-disabled", String(!state.viewport.editable));
        }
      } else {
        const box = item.boxes.find(value => value.id === state.selection.boxId);
        make("p", "", details, item.boxes.length + (item.boxes.length === 1 ? " box" : " boxes") + (box ? " · Selected: " + box.width + " × " + box.height : ""));
        if (commit) {
          const timingControls = make("div", "yt-editor__timing", details);
          const actionButton = (parent, key, label, disabled, callback) => {
            const node = button(parent, label, () => { if (node.isConnected && node.getAttribute("aria-disabled") !== "true") callback(); });
            node.dataset.action = key;
            node.setAttribute("aria-disabled", String(disabled));
            return node;
          };
          for (const [field, title] of [["fadeIn", "Fade in"], ["fadeOut", "Fade out"]]) {
            const value = fadeSeconds({ fadeIn: item.fadeInSeconds, fadeOut: item.fadeOutSeconds }, field);
            const disabled = !state.viewport.editable || (field === "fadeOut" && !item.off);
            const row = make("div", "yt-editor__actions", timingControls);
            make("span", "yt-editor__fade-label", row, title + ": " + value.toFixed(1) + " s");
            for (const direction of [-1, 1]) {
              const node = actionButton(row, field + direction, direction < 0 ? "−" : "+",
                disabled || (direction < 0 ? value <= .1 : value >= 2),
                () => controller.timingEdit(item.id, { kind: "fade", field, direction }));
              node.setAttribute("aria-label", (direction < 0 ? "Decrease " : "Increase ") + title.toLowerCase());
            }
          }
          actionButton(timingControls, "through-end", "Through end", !state.viewport.editable || !item.off,
            () => controller.timingEdit(item.id, { kind: "end", target: "beyond" }));
          if (item.off?.ordinal === item.on.ordinal) make("p", "yt-editor__hint", timingControls,
            "Same-word legacy timing. Move the start earlier or end later, or choose Through end.");
          const controls = make("div", "yt-editor__actions", details);
          actionButton(controls, "add-box", "Add box", !state.viewport.editable, () => controller.addBox());
          actionButton(controls, "remove-box", item.boxes.length === 1 ? "Remove last box and highlight" : "Remove box",
            !state.viewport.editable, () => controller.remove(true));
          actionButton(controls, "delete-highlight", "Delete highlight", !state.viewport.editable, () => controller.remove(false));
        }
      }
      make("p", "yt-editor__hint", details, state.selection.kind === "camera"
        ? (commit ? "Drag the frame or a corner to change its crop." : "Geometry and timing editing is not available yet.") : "Select a box to move or resize it.");
    } else {
      make("h3", "yt-editor__heading", details, "Presentation");
      make("p", "", details, state.timeline ? "Choose a word to add a camera frame or highlight, or select an existing item."
        : waiting ? "This clip’s words aren’t timed yet. Timing will be ready in about a day. Then you can add camera moves and highlights here. Until then, the page uses the default camera."
        : "Verified word timing is unavailable. Saved work is kept.");
      if (!state.viewport.imageSrc) make("p", "yt-editor__hint", details, "An authorized page capture is required to edit.");
    }
    inspector.scrollTop = showTransition || (showCamera && compactFramings.childElementCount) ? 0 : inspectorTop;
    if (inspectorFocused) {
      const replacement = focusedKey && [...inspector.querySelectorAll("[data-action]:not(:disabled)")]
        .find(node => node.dataset.action === focusedKey);
      // A save can remove or rule out the focused control. Keep keyboard undo inside the editor.
      (replacement || details).focus({ preventScroll: true });
    }
    // A control that is removed or disabled drops focus to the page, where
    // Cmd+Z belongs to the script behind this editor.
    if (heldFocus && (!shell.contains(doc.activeElement) || doc.activeElement.matches(":disabled"))) {
      details.focus({ preventScroll: true });
    }
  }
  const initial = controller.snapshot();
  viewport = mountYouTubeViewport(sourceMount, initial.viewport, {
    ...controller.viewportCallbacks,
    onSelect(hit) { if (current() && !disposed) { controller.viewportCallbacks.onSelect(hit); viewport.revealSelection(); } },
  });
  timeline = mountYoutubeTimeline(timelineMount, initial.timeline, {
    ...controller.timelineCallbacks,
    ...(playback ? transport : {}),
    ...(waiting ? { unavailableText: "Timing will be ready in about a day" } : {}),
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
  listen(compact, "change", () => {
    render(controller.snapshot());
    if (compactFramings.childElementCount) inspector.scrollTop = 0;
  });
  listen(shell, "keydown", event => {
    if (event.key === "Escape") {
      if (controller.hasDraft()) { event.preventDefault(); controller.cancel(); }
      else if (!event.defaultPrevented) { event.preventDefault(); controller.leave(); }
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[zZ]$/.test(event.key)) {
      event.preventDefault(); controller.history(event.shiftKey ? "redo" : "undo");
    }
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

      }).catch(() => { if (!disposed && current()) previewStatus.textContent = sourceStatus.textContent = "Capture unavailable"; });
    } catch { previewStatus.textContent = sourceStatus.textContent = "Capture unavailable"; }
  }

  return () => {
    if (disposed) return;
    disposed = true; haltPreview(); controller.dispose(); abort.abort(); observer.disconnect();
    if (drag && divider.hasPointerCapture(drag.id)) divider.releasePointerCapture(drag.id);
    viewport.dispose(); timeline.dispose();
    shot.removeAttribute("src");
    if (url) win.URL.revokeObjectURL(url);
    shell.remove();
  };
}
