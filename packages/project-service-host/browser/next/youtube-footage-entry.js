import { mountYouTubePresentationEditor } from "./youtube-presentation-editor.js";
import { mountOccurrenceFootage } from "../research-panel.js";
import { cueExcerpt } from "../footage-trim-timing.js";
import { footageOccurrences } from "./z31-footage-model.js";
import { matchesPresentationProjection, placementSummary } from "./youtube-presentation-model.js";

export function footageCardIndex(doc) {
  return new Map(footageOccurrences(doc).filter(card => card.clipId).map(card => [JSON.stringify([card.rowId, card.placementId, card.payloadId]), card]));
}
export function footageCardForNode(doc, node, index) {
  if (!node) return null;
  return (index ?? footageCardIndex(doc)).get(JSON.stringify(["data-z31-row", "data-z31-placement", "data-z31-payload"].map(name => node.getAttribute(name)))) ?? null;
}
export function footageSelector(card) {
  if (card?.kind === "visual_only" && card.placementId === card.rowId) return { clipRowId: card.rowId };
  if (["primary", "unattached"].includes(card?.kind)) return { payloadId: card.payloadId };
  return null;
}
export function summaryText(projection) {
  const summary = placementSummary(projection.saved, projection.resolution, projection.durationSeconds);
  const label = summary.state === "kept" ? "Kept · " + summary.total + " items"
    : summary.state === "active" ? summary.frames.active + "/" + summary.frames.total + " camera frames · " +
      summary.groups.active + "/" + summary.groups.total + " highlights"
    : { empty: "Empty", off: "Off", review: "Needs review" }[summary.state];
  return [label, summary.duration].filter(Boolean).join(" · ");
}

// Same real occurrence trim controls and controller as classic Authoring;
// no independent range or media state is created by the presentation entry.
const markup = `<aside id="occurrence-footage" class="occurrence-footage footage-panel" aria-label="Footage in this script" hidden>
        <section data-occurrence-preview class="footage-panel__preview" aria-label="Occurrence playback">
          <div class="footage-panel__preview-heading">
            <h3 data-occurrence-preview-title></h3>
            <button type="button" data-occurrence-preview-close aria-label="Close occurrence footage">Close</button>
          </div>
          <p data-occurrence-preview-range class="footage-panel__hint"></p>
          <div data-occurrence-player-mount class="footage-panel__player-mount"></div>
          <p data-occurrence-player-status class="footage-panel__hint" role="status" aria-live="polite"></p>
          <div class="footage-panel__player-controls">
            <button type="button" data-occurrence-play>Play saved range</button>
            <button type="button" data-occurrence-replay hidden>Replay from start</button>
            <button type="button" data-occurrence-toggle aria-expanded="false" aria-controls="occurrence-trim-controls">Trim</button>
            <button type="button" data-occurrence-bind hidden>Bind verified footage</button>
          </div>
        </section>
        <p data-occurrence-range role="status"></p>
        <div id="occurrence-trim-controls" hidden>
          <label>Playhead<input type="range" data-occurrence-scrub></label>
          <div class="footage-panel__player-controls">
            <button type="button" data-occurrence-previous aria-label="Previous source frame">‹ Frame</button>
            <button type="button" data-occurrence-next aria-label="Next source frame">Frame ›</button>
            <span data-occurrence-playhead></span>
            <button type="button" data-occurrence-set-in aria-keyshortcuts="I">Set in (I)</button>
            <button type="button" data-occurrence-set-out aria-keyshortcuts="O">Set out (O)</button>
            <button type="button" data-occurrence-clear-out>Clear out</button>
          </div>
          <div class="occurrence-footage__trim-rail">
            <label for="occurrence-in">In boundary</label>
            <label for="occurrence-out">Out boundary (exclusive)</label>
            <div data-occurrence-selection aria-hidden="true"></div>
            <input id="occurrence-in" type="range" data-occurrence-in>
            <input id="occurrence-out" type="range" data-occurrence-out>
          </div>
          <button type="button" data-occurrence-reset>Reset to logged range</button>
          <p data-occurrence-anchor-note class="footage-panel__hint" hidden>Narration anchors stay fixed. If the footage is too short, choose other footage or edit the interval in the script.</p>
        </div>
        <p data-occurrence-feedback role="status" class="footage-panel__hint"></p>
        <div class="occurrence-footage__transcript">
          <p data-occurrence-transcript></p>
          <p data-occurrence-timing class="footage-panel__hint"></p>
          <button type="button" data-occurrence-transcript-full hidden>Show full transcript</button>
        </div>
      <section data-youtube-presentation-entry hidden></section>
</aside>`;

export function mountYouTubeFootageEntry({ root, frame, edits, savedProject, request = fetch }) {
  const document = root.ownerDocument;
  const cardNodes = () => [...root.querySelectorAll("[data-z31-footage]")];
  const findCard = entry => cardNodes().find(node => node.getAttribute("data-z31-row") === entry.rowId &&
    node.getAttribute("data-z31-placement") === entry.placementId);
  const currentCard = node => footageCardForNode(edits.state().document, node);
  const index = footageCardIndex(edits.state().document);
  const eligibleNodes = cardNodes().filter(node => footageSelector(footageCardForNode(null, node, index)));
  for (const node of eligibleNodes) node.removeAttribute("data-z31-unwired");
  const open = (node, trim = false) => {
    const card = currentCard(node);
    if (footageSelector(card)) void edits.openFootage(card, trim);
  };
  const clicked = event => {
    const card = event.target.closest?.("[data-z31-footage]");
    if (!eligibleNodes.includes(card) || event.target.closest("[data-vmore], [data-cmt-marker], input, a") ||
        (event.target.closest("button") && event.target.closest("button") !== card)) return;
    open(card);
  };
  const keydown = event => {
    if (!["Enter", " "].includes(event.key) || !eligibleNodes.includes(event.target)) return;
    event.preventDefault(); open(event.target);
  };
  // Keep the first click after typing from being consumed by a focus-out remount.
  const pointerdown = event => {
    const card = event.target.closest?.("[data-z31-footage]");
    if (eligibleNodes.includes(card) && !event.target.closest("[data-vmore], [data-cmt-marker], input, a") &&
        (!event.target.closest("button") || event.target.closest("button") === card)) event.preventDefault();
  };
  root.addEventListener("click", clicked);
  root.addEventListener("keydown", keydown);
  root.addEventListener("pointerdown", pointerdown);
  const disposeListeners = () => {
    root.removeEventListener("click", clicked);
    root.removeEventListener("keydown", keydown);
    root.removeEventListener("pointerdown", pointerdown);
  };
  const selection = edits.footage;
  if (!selection) return disposeListeners;
  const node = findCard(selection.card);
  const card = currentCard(node);
  if (!card || card.payloadId !== selection.card.payloadId || !footageSelector(card)) {
    edits.closeFootage(); return disposeListeners;
  }

  node.setAttribute("aria-expanded", "true");
  const template = document.createElement("template");
  template.innerHTML = markup;
  const panel = template.content.firstElementChild;
  panel.setAttribute("data-next-occurrence-footage", "");
  frame.append(panel);
  const controller = new AbortController();
  let disposed = false;
  let basisCache;
  const getBasis = () => {
    const state = edits.state();
    if (!state?.writable || state.save !== "saved") return null;
    if (basisCache?.document !== state.document || basisCache?.revision !== state.revision || basisCache?.digest !== state.digest)
      basisCache = { document: state.document, projectId: state.document.projectId, revision: state.revision, digest: state.digest };
    return basisCache;
  };
  const mediaRequest = async (basis, owner, action, { signal, frame } = {}) => {
    if (disposed || basis !== getBasis()) throw new Error("The saved script changed. Reopen this footage.");
    const response = await request("/authoring/research-media", { method: "POST", credentials: "same-origin",
      cache: "no-store", redirect: "error", headers: { ...savedProject.requestHeaders, "Content-Type": "application/json" },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(125000), ...(signal ? [signal] : [])]),
      body: JSON.stringify({ timelineProjectId: basis.projectId, expectedRevision: basis.revision,
        expectedDigest: basis.digest, expectedRowEditRevision: basis.document.rowEditRevision ?? 0,
        ...owner, action, ...(frame === undefined ? {} : { frame }) }) });
    if (!response.ok) throw Object.assign(new Error("Verified footage unavailable"), {
      status: response.status, body: await response.json().catch(() => null) });
    const result = await (["describe", "bind"].includes(action) ? response.json() : response.blob());
    if (disposed || basis !== getBasis()) throw new Error("The saved script changed. Reopen this footage.");
    return result;
  };
  const focus = { selector: '[data-z31-footage="' + CSS.escape(card.key) + '"]' };
  const trim = mountOccurrenceFootage({ root: panel, getDocument: () => edits.state().document, getBasis,
    mediaRequest, excerpt: cueExcerpt, findCard, onClose() {
      edits.closeFootage(); node.setAttribute("aria-expanded", "false"); node.focus(); disposePanel();
    }, commit: (basis, command) => edits.trimFootage(basis, command, focus),
    bind: (basis, owner) => edits.bindFootage(basis, owner, focus) });
  if (!selection.editor) trim.show(card.rowId, card.placementId, selection.trim);
  panel.querySelector("[data-occurrence-toggle]").addEventListener("click", event => {
    selection.trim = event.currentTarget.getAttribute("aria-expanded") === "true";
  });

  const entry = panel.querySelector("[data-youtube-presentation-entry]");
  let projection;
  const toggle = document.createElement("input"); toggle.type = "checkbox";
  const label = document.createElement("label"); label.append(toggle, " Present on YouTube page");
  const summary = document.createElement("p"); summary.setAttribute("role", "status");
  const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Edit presentation";
  entry.append(label, summary, edit);
  const refresh = () => {
    if (!projection || disposed || controller.signal.aborted) return;
    const matches = matchesPresentationProjection(edits.state(), card, projection) && edits.state().save === "saved";
    toggle.checked = !!projection.saved?.enabled;
    toggle.disabled = !matches || !(toggle.checked ? projection.canDisable : projection.canEnable);
    edit.disabled = !matches || !toggle.checked;
    summary.textContent = summaryText(projection) +
      (projection.captureStatus === "ready" ? "" : " · Capture unavailable");
  };
  toggle.addEventListener("change", async () => {
    if (disposed || controller.signal.aborted || edits.footage !== selection) return;
    const enabled = toggle.checked;
    toggle.disabled = edit.disabled = true;
    const result = await edits.togglePresentation(card, projection, enabled, focus);
    if (!disposed && !controller.signal.aborted && !result.ok) { refresh(); summary.textContent = result.message; }
  });
  let disposeEditor, unregisterEditor, editorAbort, ownedPending = false;
  const current = () => !disposed && !controller.signal.aborted && edits.footage === selection &&
    edits.state().writable && edits.state().save === "saved" && matchesPresentationProjection(edits.state(), card, projection);
  const closeEditor = () => {
    editorAbort?.abort(); editorAbort = undefined;
    disposeEditor?.(); disposeEditor = undefined;
    selection.editor = false; ownedPending = false;
    unregisterEditor?.(); unregisterEditor = undefined;
    if (disposed || controller.signal.aborted || edits.footage !== selection) return;
    trim.show(card.rowId, card.placementId, selection.trim);
    refresh();
    if (!edit.disabled) edit.focus({ preventScroll: true });
  };
  const openEditor = () => {
    if (disposeEditor || !current() || !projection.saved?.enabled) return;
    selection.editor = true;
    trim.close(false);
    disposeEditor = mountYouTubePresentationEditor({ frame, card, projection, current, onDone: closeEditor,
      commit: (basis, authored, label, desired) => {
        void edits.authoredPresentation(card, basis, authored, label, focus, desired);
      } });
    const mount = disposeEditor;
    const signal = (editorAbort = new AbortController()).signal;
    unregisterEditor = edits.registerPresentation(selection, {
      begin() {
        if (disposeEditor !== mount || !current() || !mount.begin()) return false;
        ownedPending = true;
        return true;
      },
      async finish(result, desired) {
        if (disposeEditor !== mount || disposed || edits.footage !== selection) return false;
        if (!result.ok || result.changed === false) {
          ownedPending = false;
          if (!current()) { closeEditor(); return false; }
          mount.resume(result.message);
          return true;
        }
        // Only the exact acknowledged receipt may replace this mount's basis.
        // A concurrent change or capture/pin change must close the old editor.
        const receipt = result.document;
        let next;
        try {
          if (edits.state().document === receipt)
            next = await edits.presentation(card, signal);
        } catch { /* fail closed */ }
        if (disposeEditor !== mount || disposed || edits.footage !== selection) return false;
        ownedPending = false;
        const sameCapture = next?.captureStatus === projection.captureStatus &&
          next?.saved?.capture.captureId === projection.saved.capture.captureId &&
          next?.saved?.capture.revisionId === projection.saved.capture.revisionId &&
          next?.saved?.capture.rasterDigest === projection.saved.capture.rasterDigest;
        if (!next?.saved?.enabled || !sameCapture || edits.state().document !== receipt ||
            edits.state().save !== "saved" || !edits.state().writable ||
            !matchesPresentationProjection(edits.state(), card, next)) {
          closeEditor(); return false;
        }
        projection = next;
        refresh();
        return mount.refresh(next, desired);
      },
    });
  };
  edit.addEventListener("click", openEditor);
  const unsubscribe = edits.subscribe(() => {
    if (disposed || controller.signal.aborted) return;
    refresh();
    if (disposeEditor && (!edits.state().writable || edits.footage !== selection || (!current() && !ownedPending))) closeEditor();
    if (!disposeEditor) trim.update();
  });
  void edits.presentation(card, controller.signal).then(value => {
    if (disposed || controller.signal.aborted || !value ||
        !matchesPresentationProjection(edits.state(), card, value)) {
      if (!disposed && selection.editor) closeEditor();
      return;
    }
    projection = value; entry.hidden = false; refresh();
    if (selection.editor) { if (current() && projection.saved?.enabled) openEditor(); else closeEditor(); }
  }).catch(() => { if (selection.editor && !disposed) closeEditor(); });
  function disposePanel() {
    if (disposed) return;
    disposed = true;
    if (disposeEditor) selection.editor = false;
    editorAbort?.abort(); disposeEditor?.(); unregisterEditor?.(); controller.abort(); unsubscribe(); trim.dispose(); panel.remove();
  }
  return () => { disposePanel(); disposeListeners(); };
}
