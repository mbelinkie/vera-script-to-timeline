import { mountYouTubePresentationEditor } from "./youtube-presentation-editor.js";
import { mountOccurrenceFootage } from "../research-panel.js";
import { cueExcerpt } from "../footage-trim-timing.js";
import { footageOccurrences } from "./z31-footage-model.js";
import { compareTrimProjections, previewTrim, proposedInterval } from "./youtube-trim-projection.js";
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

function impactText(impact) {
  const { excluded, shortened, restored } = impact.counts;
  const counts = [excluded && excluded + " inactive", shortened && shortened + " shortened",
    restored && restored + " restored"].filter(Boolean).join(" · ");
  return impact.severity === "all" ? "All presentation items excluded · " + counts : counts;
}
function changeLabel(projection, change) {
  const { frames, groups } = projection.resolution;
  const label = (items, id) => items.find(item => item.id === id)?.label ?? id;
  if (change.kind === "transition") return "Transition " + change.id.map(id => label(frames, id)).join(" → ");
  return change.kind === "frame" ? "Camera " + label(frames, change.id) : "Highlight " + label(groups, change.id);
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
          <p data-youtube-trim-preview role="status" aria-live="polite" hidden></p>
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
  let projection, projectionFinished = false;
  // The descriptor and presentation are independent authorized reads. Do not
  // allow a new trim against a remounted (e.g. undone) range before its exact
  // presentation read has settled. A terminal unavailable read still permits
  // ordinary trim; stale results never unlock a different saved basis.
  const projectionBasis = getBasis();
  const canTrim = basis => {
    const row = basis.document.activeDraft.blocks.find(item => item.id === card.rowId);
    const payload = card.kind === "visual_only" && card.placementId === card.rowId ? row?.payload
      : card.kind === "primary" ? row?.primaryVisualSequence?.slots.find(slot =>
        slot.kind === "content" && slot.id === card.placementId)?.payload : null;
    const enabled = payload?.payloadId === card.payloadId && payload.youtubePresentation?.enabled;
    return !enabled || (projectionFinished && (basis === projectionBasis ||
      matchesPresentationProjection(basis, card, projection)));
  };
  const preview = panel.querySelector("[data-youtube-trim-preview]");
  function renderProposal(proposal) {
    const result = proposal && matchesPresentationProjection(proposal.basis, card, projection) &&
      proposal.basis === getBasis() &&
      previewTrim(projection, proposal.interval, proposal.command);
    const impact = result?.notice;
    preview.hidden = !impact;
    preview.textContent = impact ? impactText(impact) : "";
    preview.title = preview.textContent;
    preview.toggleAttribute("data-warning", !!result?.preview.warning);
  }
  const focus = { selector: '[data-z31-footage="' + CSS.escape(card.key) + '"]' };
  const trim = mountOccurrenceFootage({ root: panel, getDocument: () => edits.state().document, getBasis,
    mediaRequest, excerpt: cueExcerpt, findCard, canTrim, onProposal: renderProposal, onClose() {
      edits.closeFootage(); node.setAttribute("aria-expanded", "false");
      disposePanel(); node.focus();
    }, commit: (basis, command) => edits.trimFootage(basis, command, focus, projection),
    bind: (basis, owner) => edits.bindFootage(basis, owner, focus) });
  if (!selection.editor) trim.show(card.rowId, card.placementId, selection.trim);
  panel.querySelector("[data-occurrence-toggle]").addEventListener("click", event => {
    selection.trim = event.currentTarget.getAttribute("aria-expanded") === "true";
  });

  const entry = panel.querySelector("[data-youtube-presentation-entry]");
  const toggle = document.createElement("input"); toggle.type = "checkbox";
  const label = document.createElement("label"); label.append(toggle, " Present on YouTube page");
  const summary = document.createElement("p"); summary.setAttribute("role", "status");
  const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Edit presentation";
  const notice = document.createElement("section");
  notice.dataset.youtubeTrimNotice = ""; notice.hidden = true;
  notice.setAttribute("aria-label", "Trim consequences");
  const headline = document.createElement("p"); headline.setAttribute("role", "status");
  const explanation = document.createElement("p");
  const details = document.createElement("details");
  const detailSummary = document.createElement("summary"); detailSummary.textContent = "Affected items";
  const list = document.createElement("ul"); details.append(detailSummary, list);
  const actions = document.createElement("div"); actions.className = "youtube-trim-actions";
  const button = text => {
    const element = document.createElement("button"); element.type = "button"; element.textContent = text;
    actions.append(element); return element;
  };
  const undo = button("Undo trim"), openFromNotice = button("Open editor"), dismiss = button("Dismiss");
  notice.append(headline, explanation, details, actions);
  entry.append(label, summary, edit, notice);
  let renderedReceipt = null, renderedProjection;
  function renderReceipt(unavailable = projectionFinished) {
    const receipt = selection.trimReceipt;
    const state = edits.state();
    const exact = receipt && edits.footage === selection &&
      state.undoEpoch === receipt.undoToken && state.document === receipt.head.document &&
      state.revision === receipt.head.revision && state.digest === receipt.head.digest;
    const matched = exact && matchesPresentationProjection(state, card, projection);
    if (!exact || !state.writable || state.save !== "saved" || (!matched && !unavailable)) {
      notice.hidden = true; return;
    }
    if (renderedReceipt === receipt && renderedProjection === projection) {
      notice.hidden = !!notice.dataset.noChanges; return;
    }
    renderedReceipt = receipt; renderedProjection = projection;
    const expected = proposedInterval(receipt.before.trimRange, receipt.command);
    const actual = projection?.trimRange;
    const comparison = matched && expected && actual &&
      ["min", "max", "start", "end"].every(key => expected[key] === actual[key])
      ? compareTrimProjections(receipt.before, projection) : null;
    const impact = comparison?.notice;
    notice.hidden = !!comparison && !impact;
    notice.dataset.noChanges = notice.hidden ? "true" : "";
    notice.toggleAttribute("data-warning", !!comparison?.preview.warning);
    notice.toggleAttribute("data-all-excluded", impact?.severity === "all");
    headline.textContent = impact ? impactText(impact) + " · " + projection.durationSeconds.toFixed(1) + " s selected"
      : "Trim saved · presentation impact unavailable";
    explanation.textContent = impact
      ? "Your presentation items are kept. Extend the range to restore them automatically."
      : "The saved presentation could not be checked against the previous range.";
    details.hidden = !impact; details.open = false;
    list.replaceChildren();
    for (const change of impact?.changes ?? []) {
      const item = document.createElement("li");
      item.textContent = changeLabel(projection, change) + " — " +
        ({ excluded: "outside selected range", restored: "restored", shortened: "shortened" }[change.category]) +
        (change.after.side ? " (" + change.after.side + " edge)" : "");
      list.append(item);
    }
    openFromNotice.disabled = !matched || !projection.saved?.enabled;
  }
  undo.addEventListener("click", async () => {
    const receipt = renderedReceipt;
    undo.disabled = true;
    const result = await edits.undoTrim(receipt);
    if (!disposed && !result.ok) { edits.dismissTrimReceipt(receipt); }
    if (!disposed) undo.disabled = false;
  });
  dismiss.addEventListener("click", () => edits.dismissTrimReceipt(renderedReceipt));
  openFromNotice.addEventListener("click", () => openEditor());

  let togglePending = false;
  const refresh = () => {
    if (disposed || controller.signal.aborted) return;
    renderReceipt();
    if (!projection) return;
    const matches = matchesPresentationProjection(edits.state(), card, projection) && edits.state().save === "saved";
    // The writer notifies synchronously when its queue becomes busy. Keep
    // the requested checkbox position while that command is pending, but
    // never allow it to grant editor or write authority before acknowledgement.
    if (!togglePending) toggle.checked = !!projection.saved?.enabled;
    toggle.disabled = togglePending || !matches || !(toggle.checked ? projection.canDisable : projection.canEnable);
    edit.disabled = togglePending || !matches || !toggle.checked;
    summary.textContent = summaryText(projection) +
      (projection.captureStatus === "ready" ? "" : " · Capture unavailable");
  };
  toggle.addEventListener("change", async () => {
    if (disposed || controller.signal.aborted || edits.footage !== selection || togglePending) return;
    const enabled = toggle.checked;
    togglePending = true;
    toggle.disabled = edit.disabled = true;
    const result = await edits.togglePresentation(card, projection, enabled, focus);
    togglePending = false;
    if (!disposed && !controller.signal.aborted && !result.ok) { refresh(); summary.textContent = result.message; }
  });
  let disposeEditor;
  const current = () => !disposed && !controller.signal.aborted && edits.footage === selection &&
    edits.state().save === "saved" && matchesPresentationProjection(edits.state(), card, projection);
  const closeEditor = () => {
    disposeEditor?.(); disposeEditor = undefined;
    selection.editor = false;
    if (disposed || controller.signal.aborted || edits.footage !== selection) return;
    trim.show(card.rowId, card.placementId, selection.trim);
    refresh();
    if (!edit.disabled) edit.focus({ preventScroll: true });
  };
  const openEditor = () => {
    if (disposeEditor || !current() || !projection.saved?.enabled) return;
    selection.editor = true;
    trim.close(false);
    disposeEditor = mountYouTubePresentationEditor({ frame, card, projection, current, onDone: closeEditor });
  };
  edit.addEventListener("click", openEditor);
  const unsubscribe = edits.subscribe(() => {
    if (disposed || controller.signal.aborted) return;
    refresh();
    if (disposeEditor && !current()) closeEditor();
    if (!disposeEditor) trim.update();
  });
  void edits.presentation(card, controller.signal).then(value => {
    if (disposed || controller.signal.aborted || !value ||
        !matchesPresentationProjection(edits.state(), card, value)) {
      if (!disposed && !controller.signal.aborted) {
        projectionFinished = true; trim.update();
        if (selection.trimReceipt) { entry.hidden = false; toggle.disabled = edit.disabled = true; renderReceipt(true); }
        if (selection.editor) closeEditor();
      }
      return;
    }
    projection = value; projectionFinished = true; entry.hidden = false; refresh(); trim.update();
    if (selection.editor) { if (current() && projection.saved?.enabled) openEditor(); else closeEditor(); }
  }).catch(() => {
    if (disposed || controller.signal.aborted) return;
    projectionFinished = true; trim.update();
    if (selection.trimReceipt) { entry.hidden = false; toggle.disabled = edit.disabled = true; renderReceipt(true); }
    if (selection.editor) closeEditor();
  });
  function disposePanel() {
    if (disposed) return;
    disposed = true;
    disposeEditor?.();
    controller.abort();
    unsubscribe();
    trim.dispose();
    panel.remove();
  }
  return () => { disposePanel(); disposeListeners(); };
}
