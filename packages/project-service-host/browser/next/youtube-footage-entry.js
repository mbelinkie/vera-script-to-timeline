import { createArticlePreviewClock, paintArticleFrame } from "./article-presentation-player.js";
import { mountYouTubePresentationEditor } from "./youtube-presentation-editor.js";
import { mountOccurrenceFootage } from "../research-panel.js";
import { cueExcerpt } from "../footage-trim-timing.js";
import { footageOccurrences } from "./z31-footage-model.js";
import { compareTrimProjections, previewTrim, proposedInterval } from "./youtube-trim-projection.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";
import { matchesPresentationProjection, placementSummary, presentationReadBody, captureWarningText } from "./youtube-presentation-model.js";

// The page shows exactly the saved revision it names. In a shared script (#1979) that
// can come a moment after everything is saved, while someone else is still typing.
const withoutIdentity = ({ identity: _identity, ...rest }) => rest;
function presentationIn(document, card) {
  const row = document.activeDraft.blocks.find(value => value.id === card.rowId);
  return (row?.type === "visual_only" ? row.payload :
    row?.primaryVisualSequence?.slots.find(slot => slot.id === card.placementId && slot.kind === "content")?.payload)?.youtubePresentation;
}
const settled = state => state.settled ?? state.save === "saved";

export function footageCardIndex(doc) {
  return new Map(footageOccurrences(doc).filter(card => card.clipId).map(card => [JSON.stringify([card.rowId, card.placementId, card.payloadId]), card]));
}
export function footageCardForNode(doc, node, index) {
  if (!node) return null;
  return (index ?? footageCardIndex(doc)).get(JSON.stringify(["data-z31-row", "data-z31-placement", "data-z31-payload"].map(name => node.getAttribute(name)))) ?? null;
}
function footageOwnerSelector(card) {
  if (card?.kind === "visual_only" && card.placementId === card.rowId) return { clipRowId: card.rowId };
  if (["primary", "unattached"].includes(card?.kind)) return { payloadId: card.payloadId };
  return null;
}

export function footageTrimSelector(card) {
  return card?.transcriptEvidence === "none" ? null : footageOwnerSelector(card);
}

export function footageSelector(card) {
  if (card?.transcriptEvidence === "none" && !card.plain?.hasLocalPreview) return null;
  // Additional wordless visuals can play media through their own payload.
  if (card?.kind === "visual_only" && card.clipId && card.placementId !== card.rowId &&
      card.placementId === card.payloadId) return { additionalPayloadId: card.payloadId };
  return footageOwnerSelector(card);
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

// The panel owns one exact occurrence, not a clip shared by several cards.
function occurrenceKey(card) {
  return JSON.stringify([card.rowId, card.placementId, card.payloadId]);
}

// Subscribe to the acknowledged head rather than a DOM event. Record the
// attempted identity before calling the read (which may itself notify).
// A failed/unavailable read is not a reason to spin on the same head.
export function subscribePresentation({ edits, selection, signal, paint }) {
  let attempt, indexedDocument, cardIndex;
  const cancel = () => { attempt?.controller.abort(); attempt = undefined; };
  const active = () => !signal.aborted && edits.footage === selection;
  const update = () => {
    if (!active()) { cancel(); return; }
    const state = edits.state();
    if (!state?.writable || !settled(state)) {
      paint({ card: attempt?.card, projection: null, settled: false });
      return;
    }
    if (indexedDocument !== state.document) {
      indexedDocument = state.document;
      cardIndex = footageCardIndex(indexedDocument);
    }
    const card = cardIndex.get(occurrenceKey(selection.card));
    const body = presentationReadBody(state.document.projectId, state, card);
    if (!body) {
      cancel();
      paint({ card, projection: null, settled: true });
      return;
    }
    const key = JSON.stringify([state.document.id, body, card.kind, card.placementId, card.clipKey, card.clipVersion]);
    if (attempt?.key === key) {
      paint({ card, projection: matchesPresentationProjection(state, card, attempt.value) ? attempt.value : null,
        settled: attempt.settled });
      return;
    }
    cancel();
    const pending = { key, card, controller: new AbortController(), settled: false };
    attempt = pending;
    paint({ card, projection: null, settled: false });
    if (!active() || attempt !== pending) return;
    // Defer invocation until the attempt is registered even for synchronous
    // notifications, and ignore responses from cancelled or superseded reads.
    void Promise.resolve().then(() => active() && attempt === pending
      ? edits.presentation(card, pending.controller.signal) : null).then(value => {
      if (!active() || attempt !== pending) return;
      pending.value = value;
      pending.settled = true;
      update();
    }, () => {
      if (!active() || attempt !== pending) return;
      pending.settled = true;
      update();
    });
  };
  const unsubscribe = edits.subscribe(update);
  const dispose = () => { cancel(); unsubscribe(); signal.removeEventListener("abort", dispose); };
  signal.addEventListener("abort", dispose, { once: true });
  update();
  return dispose;
}

export function paintPresentationControls({ entry, toggle, edit, summary }, projection, settled) {
  toggle.checked = !!projection?.saved?.enabled;
  toggle.disabled = !projection || !(toggle.checked ? projection.canDisable : projection.canEnable || projection.canAcquireCapture);
  edit.disabled = !projection || !toggle.checked;
  if (projection) {
    entry.hidden = false;
    summary.textContent = summaryText(projection) +
      (projection.captureStatus === "ready" ? "" : projection.canAcquireCapture ? " · Check to capture page" : " · Capture unavailable");
  } else {
    summary.textContent = settled ? "Presentation unavailable" : "Checking presentation…";
  }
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
  for (const node of cardNodes()) node.setAttribute("data-audit-controller", "true");
  for (const node of eligibleNodes) node.removeAttribute("data-z31-unwired");
  const open = (node, trim = false) => {
    const card = currentCard(node);
    if (footageSelector(card)) void edits.openFootage(card, trim && !!footageTrimSelector(card));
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
    if (!state?.writable || !settled(state)) return null;
    if (basisCache?.document !== state.document || basisCache?.revision !== state.revision || basisCache?.digest !== state.digest)
      basisCache = { document: state.document, projectId: state.document.projectId, revision: state.revision, digest: state.digest };
    return basisCache;
  };
  const mediaRequest = async (basis, owner, action, { signal, frame } = {}) => {
    if (disposed || basis !== getBasis()) throw new Error("The saved script changed. Reopen this footage.");
    // A signed-in session asks under its own write session.
    const response = await (edits.request ?? request)("/authoring/research-media", { method: "POST", credentials: "same-origin",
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
  let projection, projectionCard, settledBasis, toggling, captureFeedback;
  // The descriptor and presentation are independent authorized reads. Do not
  // allow a new trim against a remounted (e.g. undone) range before its exact
  // presentation read has settled. A terminal unavailable read still permits
  // ordinary trim; stale results never unlock a different saved basis.
  const canTrim = basis => {
    // The toggle owns an explicit script redraw after its save. The old
    // panel must not begin a trim against the new acknowledged basis while
    // that redraw is still pending (including when the presentation is off).
    // The replacement panel also mounts before the page's asynchronous
    // redraw (including focus restoration) finishes. Don't start a gesture
    // that can be cancelled by that late focus change.
    if ((toggling && (!toggling.acquiring || toggling.stage === "saving")) || edits.redrawing) return false;
    const row = basis.document.activeDraft.blocks.find(item => item.id === card.rowId);
    const payload = card.kind === "visual_only" && card.placementId === card.rowId ? row?.payload
      : card.kind === "primary" ? row?.primaryVisualSequence?.slots.find(slot =>
        slot.kind === "content" && slot.id === card.placementId)?.payload : null;
    const enabled = payload?.payloadId === card.payloadId && payload.youtubePresentation?.enabled;
    return !enabled || basis === settledBasis;
  };
  const preview = panel.querySelector("[data-youtube-trim-preview]");
  function renderProposal(proposal) {
    // A disabled presentation allows ordinary trim before its projection
    // arrives. Normalize a missing or mismatched projection to null rather
    // than the boolean false returned by the guard (which has no preview).
    const result = proposal && matchesPresentationProjection(proposal.basis, card, projection) &&
      proposal.basis === getBasis()
      ? previewTrim(projection, proposal.interval, proposal.command) : null;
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
  frame.addEventListener("vera-contributions-bar", trim.position, { signal: controller.signal });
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
  const warningReview = document.createElement("section"); warningReview.hidden = true;
  entry.append(label, summary, warningReview, edit, notice);
  let renderedReceipt = null, renderedProjection;
  function renderReceipt() {
    const receipt = selection.trimReceipt;
    const state = edits.state();
    const exact = receipt && state && edits.footage === selection &&
      state.undoEpoch === receipt.undoToken && state.document === receipt.head.document &&
      state.revision === receipt.head.revision && state.digest === receipt.head.digest;
    const matched = exact && matchesPresentationProjection(state, projectionCard, projection);
    if (!exact || !state.writable || !settled(state) || (!matched && !checked)) {
      notice.hidden = true; return;
    }
    entry.hidden = false;
    if (renderedReceipt === receipt && renderedProjection === projection) {
      notice.hidden = !!notice.dataset.noChanges; return;
    }
    // This trim is saved now: a first save that failed (#1839) left "Trim not applied" here.
    if (renderedReceipt !== receipt) panel.querySelector("[data-occurrence-feedback]").textContent = "";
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

  const controls = { entry, toggle, edit, summary };
  paintPresentationControls(controls, null, false);
  let disposeEditor, owned, checked = false;
  const sameSession = () => !disposed && !controller.signal.aborted && edits.footage === selection;
  const current = () => {
    if (!sameSession()) return false;
    const state = edits.state();
    if (!state?.writable) return false;
    if (owned) {
      // Only this transaction may span the old saved head and its next
      // revision; neither state is editable until its exact receipt and read.
      const i = owned.before.identity;
      return ["saving", "saved"].includes(state.save) && state.document.id === i.documentId &&
        state.document.projectId === i.projectId &&
        (state.revision === i.revision && state.document === owned.document && state.digest === i.digest ||
         state.revision === i.revision + 1 && state.document.rowEditRevision === i.rowEditRevision + 1 ||
         // Someone else's saves can come before and after this one in a shared script.
         edits.live);
    }
    // In a shared script the revision moves with every word anyone types. This footage
    // is still current while its own presentation is; the save checks the exact revision.
    if (edits.live) return !!projectionCard && !!projection &&
      same(presentationIn(state.document, projectionCard) ?? null, projection.saved ?? null);
    return state.save === "saved" && !!projectionCard && matchesPresentationProjection(state, projectionCard, projection);
  };
  const refresh = () => {
    if (disposed || controller.signal.aborted) return;
    // While a toggle saves, keep showing the user's choice; the save's own
    // state changes must not flip the box back to the old saved value.
    renderReceipt();
    if (toggling) {
      const attempt = toggling;
      if (attempt.acquiring && attempt.stage !== "saving" && attempt.basis !== getBasis()) attempt.controller.abort();
      toggle.checked = attempt.enabled && !attempt.controller.signal.aborted;
      toggle.disabled = !attempt.acquiring || attempt.stage === "saving" || attempt.controller.signal.aborted;
      edit.disabled = true;
      if (attempt.acquiring) summary.textContent = attempt.controller.signal.aborted ? "Capture cancelled · footage unchanged" :
        attempt.stage === "review" ? "Review the page before using it" :
          attempt.stage === "saving" ? "Saving YouTube presentation…" : "Capturing YouTube page…";
      return;
    }
    paintPresentationControls(controls, current() ? projection : null, checked);
    if (captureFeedback && captureFeedback.basis === getBasis()) summary.textContent = captureFeedback.message;
  };
  // Only an explicit acknowledgement of the verified preview authorizes a
  // review-required candidate. Closing, unchecking or changing the head declines it.
  const reviewCapture = (attempt, observation, signal) => new Promise(resolve => {
    if (signal.aborted || toggling !== attempt || observation.preview?.mimeType !== "image/png" ||
        typeof observation.preview.base64 !== "string" || !Array.isArray(observation.warningCodes)) {
      resolve(false); return;
    }
    let url;
    try {
      const bytes = Uint8Array.from(atob(observation.preview.base64), ch => ch.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    } catch { resolve(false); return; }
    const text = document.createElement("p");
    text.textContent = captureWarningText(observation.warningCodes);
    const image = document.createElement("img"); image.alt = "Captured YouTube page for review";
    image.style.maxWidth = "100%"; image.src = url;
    const accept = document.createElement("button"); accept.type = "button"; accept.textContent = "Use this page";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Keep plain footage";
    const finish = accepted => {
      signal.removeEventListener("abort", abort);
      URL.revokeObjectURL(url);
      warningReview.replaceChildren(); warningReview.hidden = true;
      resolve(accepted);
    };
    const abort = () => finish(false);
    signal.addEventListener("abort", abort, { once: true });
    accept.addEventListener("click", () => finish(true), { once: true });
    cancel.addEventListener("click", abort, { once: true });
    warningReview.replaceChildren(text, image, accept, cancel); warningReview.hidden = false;
    attempt.stage = "review"; refresh();
  });
  toggle.addEventListener("change", async () => {
    if (toggling) {
      if (toggling.acquiring && toggling.stage !== "saving" && !toggle.checked) toggling.controller.abort();
      refresh(); return;
    }
    if (owned || disposeEditor || !current()) { refresh(); return; }
    const enabled = toggle.checked;
    captureFeedback = undefined;
    const acquiring = enabled && projection.canAcquireCapture && !projection.canEnable;
    const attempt = toggling = { enabled, acquiring, basis: getBasis(), controller: new AbortController(), stage: "pending" };
    const signal = AbortSignal.any([controller.signal, attempt.controller.signal]);
    refresh();
    trim.update();
    let result;
    try {
      result = await edits.togglePresentation(projectionCard, projection, enabled, focus, acquiring ? {
        signal,
        onProgress(stage) { if (toggling === attempt) { attempt.stage = stage; refresh(); trim.update(); } },
        review: observation => reviewCapture(attempt, observation, signal),
      } : undefined);
    } catch {
      result = { ok: false, message: "Presentation was not confirmed. Reopen this footage." };
    } finally { if (toggling === attempt) toggling = undefined; }
    if (disposed || controller.signal.aborted) return;
    if (!result.ok && result.message && attempt.basis === getBasis())
      captureFeedback = { basis: attempt.basis, message: attempt.controller.signal.aborted ? "Capture cancelled · footage unchanged" : result.message };
    refresh();
    trim.update();
    if (!result.ok && !captureFeedback && result.message) summary.textContent = result.message;
  });
  const closeEditor = () => {
    owned = undefined;
    disposeEditor?.(); disposeEditor = undefined;
    selection.editor = false;
    if (!sameSession()) return;
    trim.show(card.rowId, card.placementId, selection.trim);
    refresh();
    if (!edit.disabled) edit.focus({ preventScroll: true });
  };
  const transact = async (before, action) => {
    const card = projectionCard;
    if (owned || before !== projection || !current()) return { ok: false, message: "Presentation changed. Reopen this footage." };
    const token = { before, document: edits.state().document };
    owned = token;
    let result;
    try {
      result = await action();
      if (owned !== token || !current()) return { ok: false };
      if (!result?.ok) return { ok: false, message: result?.message || "Presentation was not saved. Reopen this footage." };
      const head = edits.state();
      if (!edits.live && (head.save !== "saved" || head.document !== result.document || head.revision !== before.identity.revision + 1))
        return { ok: false, message: "Presentation receipt changed. Reopen this footage." };
      const next = await edits.presentation(card, controller.signal);
      if (owned !== token || !current()) return { ok: false };
      const after = edits.state();
      const moved = after.document !== head.document || after.revision !== head.revision || after.digest !== head.digest;
      if (!next || !same(next.saved, presentationIn(after.document, card)) || moved && !edits.live || after.save !== "saved" || !edits.live && !matchesPresentationProjection(after, card, next))
        return { ok: false, message: "Presentation refresh failed. Reopen this footage." };
      projection = next;
      return { ok: true, projection: next };
    } catch {
      return { ok: false, message: "Presentation refresh failed. Reopen this footage." };
    } finally {
      if (owned === token) {
        owned = undefined;
        refresh();
        if (!current()) {
          closeEditor();
          summary.textContent = "Presentation changed. Reopen this footage.";
        }
      }
    }
  };
  const openEditor = () => {
    if (disposeEditor || !current() || !projection?.saved?.enabled) return;
    selection.editor = true;
    trim.close(false);
    const editorCard = projectionCard;
    disposeEditor = mountYouTubePresentationEditor({ frame, card: editorCard, projection, current, onDone: closeEditor,
      ...(projection.narrationClock && { articlePreview: { createClock: createArticlePreviewClock, paint: paintArticleFrame } }),
      commit: (before, frames, groups, label) => transact(before,
        () => edits.setAuthoredPresentation(editorCard, before, frames, groups, label, focus)),
      history: (before, direction) => transact(before, () => edits.presentationHistory(editorCard, before, direction)),
      historyAvailable: direction => edits.presentationHistoryAvailable(editorCard, direction),
    });
  };
  edit.addEventListener("click", openEditor);
  subscribePresentation({ edits, selection, signal: controller.signal,
    paint({ card: latest, projection: value, settled: done }) {
      if (disposed || controller.signal.aborted) return;
      checked = done;
      settledBasis = done ? getBasis() : null;
      // The editor's own save and re-read own the projection until they settle.
      if (owned) return;
      if (done && !latest) {
        disposeEditor?.(); disposeEditor = undefined;
        selection.editor = false;
        edits.closeFootage(); disposePanel(); node.setAttribute("aria-expanded", "false");
        return;
      }
      if (edits.live && projection && latest && (!done || value && same(withoutIdentity(value), withoutIdentity(projection)))) {
        // Someone else's words moved the revision, not this footage: an open editor stays.
        if (done) { projection.identity = value.identity; projectionCard = latest; }
        refresh();
        if (!disposeEditor) trim.update();
        return;
      }
      // Keep the projection already held (e.g. by an open editor after its own
      // save) while it still matches the acknowledged head.
      const state = edits.state();
      const keep = !!projection && !!latest && state?.writable && state.save === "saved" &&
        matchesPresentationProjection(state, latest, projection);
      const changedProjection = !keep && projection !== value;
      if (!keep) { projectionCard = latest; projection = value; }
      refresh();
      if (disposeEditor && (changedProjection || !current())) closeEditor();
      else if (selection.editor && done) {
        if (current() && projection?.saved?.enabled) openEditor(); else closeEditor();
      }
      if (!disposeEditor) trim.update();
    } });
  function disposePanel() {
    if (disposed) return;
    disposed = true;
    owned = undefined;
    if (disposeEditor) selection.editor = false;
    disposeEditor?.();
    controller.abort();
    trim.dispose();
    panel.remove();
  }
  return () => { disposePanel(); disposeListeners(); };
}
