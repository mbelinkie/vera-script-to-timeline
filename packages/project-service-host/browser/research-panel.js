import { mountVerifiedFootagePlayer } from "./footage-player.js";
import { plainResearchCard } from "./plain-research-card.js";

const make = (doc, tag, className, content) => {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
};

// Resolve the rendered card against the current document, never against a
// catalog candidate. Resolve an attached mirror to its one authoritative owner.
function occurrenceFor(model, rowId, placementId, stashed = false) {
  if (stashed) {
    const rows = (model?.stash ?? []).flatMap(bundle => bundle.rows);
    const clip = rows.find(row => row.id === rowId) ??
      rows.find(row => row.attachedFootage?.clip.id === rowId)?.attachedFootage.clip;
    const snapshot = clip?.researchClip;
    return plainResearchCard(snapshot)?.hasLocalPreview
      ? { snapshot, selector: { stashClipRowId: rowId }, playbackOnly: true } : null;
  }
  const row = model?.activeDraft?.blocks.find(item => item.id === rowId);
  if (row?.type === "visual_only") {
    if (row.id === placementId) return { snapshot: row.researchClip, owner: row };
    const visual = row.additionalVisuals?.find(item => item.payload.payloadId === placementId);
    return visual && { snapshot: visual.researchClip, owner: visual,
      selector: { additionalPayloadId: visual.payload.payloadId }, playbackOnly: true };
  }
  if (row?.type !== "narration") return null;
  const slots = row.primaryVisualSequence?.slots ?? [];
  const slot = slots.find(item => item.id === placementId && item.kind === "content");
  const waiting = row.unattachedVisuals?.find(item => item.slotId === placementId);
  const payload = slot?.payload ?? waiting?.payload ??
    row.overlayEvents?.find(item => item.id === placementId)?.payload;
  const clip = row.attachedFootage?.clip;
  const range = clip?.visualOnlyTiming?.selectedSourceRange;
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const mirror = clip && slot && slots.length === 1 && payload?.kind === "visual" &&
    payload.pictureKind === clip.payload.pictureKind &&
    payload.framingPolicy === clip.payload.framingPolicy &&
    payload.audioPolicy === (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") &&
    same(payload.source, clip.payload.source) && same(payload.researchClip, clip.researchClip) &&
    same(payload.frameBinding, clip.frameBinding) && same(payload.selectedSourceRange, range) &&
    same(payload.sourceUsage, range ? { sourceInFrame: range.startFrame } : null);
  if (mirror) return { snapshot: clip.researchClip, owner: clip,
    fixedNarration: slot.playoutPolicy === "match_structural_interval" };
  if ((slot || waiting) && payload?.kind === "visual") return {
    snapshot: payload.researchClip,
    selector: { payloadId: payload.payloadId },
    owner: { researchClip: payload.researchClip, payload, frameBinding: payload.frameBinding,
      visualOnlyTiming: { selectedSourceRange: payload.selectedSourceRange } },
    fixedNarration: slot?.playoutPolicy === "match_structural_interval",
  };
  return { snapshot: payload?.researchClip };
}

function boundInterval(owner) {
  const b = owner?.frameBinding;
  const s = owner?.visualOnlyTiming?.selectedSourceRange;
  const pin = owner?.researchClip;
  if (!b || !s || !pin || b.clipId !== pin.clipId || b.clipVersion !== pin.clipVersion ||
    owner.payload.pictureKind !== "clip" || owner.payload.source.kind !== "media_reference" ||
    owner.payload.source.mediaReferenceId !== b.mediaReferenceId ||
    ![b.loggedStartFrame, b.loggedEndFrame, s.startFrame, s.durationFrames,
      s.startFrame + s.durationFrames].every(Number.isSafeInteger) ||
    b.loggedStartFrame < 0 || s.startFrame < b.loggedStartFrame || s.durationFrames <= 0 ||
    s.startFrame + s.durationFrames > b.loggedEndFrame) return null;
  return { min: b.loggedStartFrame, max: b.loggedEndFrame, start: s.startFrame, end: s.startFrame + s.durationFrames };
}

const mediaUnavailable = (error, plain = false) => {
  switch (error?.body?.error) {
    case "relink_required": return "Relink the original in Research before use.";
    case "research_media_missing": return "Verified media is missing. Prepare media or restore the cut, then reopen this footage.";
    case "research_media_unconfigured": return "Verified media is unavailable for this project.";
    case "research_pin_changed":
      if (plain) return "This Research clip changed. Your placed version is still saved.";
      return "The Research cut changed. Resolve the saved footage before playing it.";
    case "research_media_changed": return "The Research cut changed. Resolve the saved footage before playing it.";
    case "research_media_stale": return "The saved script changed. Reopen this footage.";
    default: return error?.status === 403 ? "You do not have access to this footage."
      : "Verified playback is unavailable for this footage.";
  }
};

export const plainPreviewUnavailable = error => mediaUnavailable(error, true);

export function mountOccurrenceFootage({ root, getDocument, getBasis, commit, mediaRequest, bind, excerpt, findCard, onClose, onProposal, canTrim }) {
  const find = name => root.querySelector(`[data-occurrence-${name}]`);
  const toggle = find("toggle");
  const controls = root.querySelector("#occurrence-trim-controls");
  const inputIn = find("in");
  const inputOut = find("out");
  const selectionRail = find("selection");
  const reset = find("reset");
  const bindButton = find("bind");
  const play = find("play");
  const replay = find("replay");
  const scrub = find("scrub");
  const previous = find("previous");
  const next = find("next");
  const setIn = find("set-in");
  const setOut = find("set-out");
  const clearOut = find("clear-out");
  const feedback = find("feedback");
  const rangeLabel = find("range");
  const status = find("player-status");
  const transcript = find("transcript");
  const fullTranscript = find("transcript-full");
  const timingNote = find("timing");
  let showFullTranscript = false;
  let wordDrag = null;
  let wordKeyProposal = null;
  let focusWordEdge = null;
  let selected, model, occurrence, interval, basis, descriptor, lookup, lookupError, playhead, gesture;
  let frameRequest = null;
  let scrubbing = false;
  let panelPosition = null;
  let moving = null;
  let openTrim = false;
  let pending = false;
  let playing = false;
  let cardRoot = null;
  let cardScope = null;

  const selectorFor = entry => entry.selector ?? (entry.owner ? { clipRowId: entry.owner.id } : null);
  const owner = () => selectorFor(occurrence);
  const player = mountVerifiedFootagePlayer(find("player-mount"),
    (action, options) => mediaRequest(basis, owner(), action, options),
    frame => { playhead = frame; renderTransport(); highlightWord(); },
    message => { status.textContent = message; },
    value => { playing = value; renderPlayLabel(); });

  const win = root.ownerDocument.defaultView;
  function cardFor(entry) {
    if (findCard) return findCard(entry);
    return [...root.ownerDocument.querySelectorAll("[data-footage-placement]")].find(node =>
      node.dataset.footagePlacement === entry.placementId &&
      node.closest("[data-row-id]")?.dataset.rowId === entry.rowId);
  }

  const cardObserver = new win.IntersectionObserver(entries => {
    const scope = cardScope;
    if (!scope) return;
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !cardRoot?.contains(target)) continue;
      cardObserver.unobserve(target);
      const entry = cardEntry(target, scope);
      if (entry && !scope.cards.has(entry.key) && !scope.queue.has(entry.key)) {
        scope.queue.set(entry.key, entry);
      }
    }
    void loadCardTiming(scope);
  });

  function cardEntry(card, scope) {
    const rowId = card.closest("[data-row-id]")?.dataset.rowId;
    const placementId = card.dataset.footagePlacement;
    const entry = occurrenceFor(scope.basis.document, rowId, placementId);
    const bounds = boundInterval(entry?.owner);
    const selector = entry && selectorFor(entry);
    if (bounds && selector) return { rowId, placementId, bounds, selector, key: JSON.stringify([rowId, placementId]) };
  }

  function observeCards(editor = cardRoot, rendered = false) {
    const current = getBasis();
    if (current?.projectId !== cardScope?.basis.projectId ||
        current?.document !== cardScope?.basis.document ||
        current?.revision !== cardScope?.basis.revision ||
        current?.digest !== cardScope?.basis.digest) {
      cardScope?.controller.abort();
      cardScope = current && { basis: current, controller: new AbortController(), cards: new Map(), queue: new Map() };
    } else if (editor === cardRoot && !rendered) {
      return;
    }
    cardRoot = editor;
    scanCards();
  }

  function scanCards() {
    cardObserver.disconnect();
    const scope = cardScope;
    if (!scope || !cardRoot) return;
    for (const card of cardRoot.querySelectorAll("[data-footage-placement]")) {
      const entry = cardEntry(card, scope);
      if (!entry) continue;
      if (!scope.cards.has(entry.key)) cardObserver.observe(card);
      else writeCardTiming(card, scope.cards.get(entry.key), entry.bounds);
    }
  }

  async function loadCardTiming(scope) {
    if (scope.loading || scope.controller.signal.aborted) return;
    scope.loading = true;
    try {
      for (const [key, entry] of scope.queue) {
        if (scope !== cardScope) return;
        try {
          const result = await mediaRequest(scope.basis, entry.selector, "describe", { signal: scope.controller.signal });
          if (scope !== cardScope) return;
          scope.cards.set(key, result.transcriptTiming ?? null);
          writeCardTiming(cardFor(entry), result.transcriptTiming, entry.bounds);
        } catch (error) {
          if (scope !== cardScope) return;
          scope.cards.set(key, null);
          if (error?.body?.error === "research_media_unconfigured") {
            for (const queued of scope.queue.keys()) scope.cards.set(queued, null);
            scope.queue.clear();
            cardObserver.disconnect();
            return;
          }
        }
        scope.queue.delete(key);
      }
    } finally {
      scope.loading = false;
    }
  }

  function position() {
    if (!selected || gesture || scrubbing) return;
    const card = (selected.opener ?? cardFor(selected))?.getBoundingClientRect();
    if (!card) return;
    const edge = 12;
    const width = root.offsetWidth;
    const stageBottom = root.ownerDocument.querySelector(".script-stage")?.getBoundingClientRect().bottom ?? win.innerHeight;
    // #793: its controls and the Show contributions bar's stay clear of each other.
    const bar = root.ownerDocument.querySelector("[data-cxbar]")?.getBoundingClientRect();
    const viewportBottom = Math.min(stageBottom, win.innerHeight, bar?.height ? bar.top : win.innerHeight) - edge;
    const left = card.left - width - edge;
    const preferredLeft = panelPosition?.left ?? (left >= edge ? left : card.right + edge);
    const editorTop = root.ownerDocument.querySelector(".app-bar")?.getBoundingClientRect().bottom ?? 0;
    const top = Math.max(editorTop + edge, Math.min(panelPosition?.top ?? card.top, viewportBottom - root.offsetHeight));
    const clampedLeft = Math.max(edge, Math.min(preferredLeft, win.innerWidth - width - edge));
    root.style.left = `${clampedLeft}px`;
    root.style.setProperty("--occurrence-top", `${top}px`);
    root.style.setProperty("--occurrence-stage-space", `${viewportBottom - top}px`);
    root.style.maxWidth = `${win.innerWidth - clampedLeft - edge}px`;
  }
  win.addEventListener("resize", position);
  const heading = find("preview-title").parentElement;
  heading.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest("button")) return;
    const bounds = root.getBoundingClientRect();
    moving = { x: event.clientX - bounds.x, y: event.clientY - bounds.y };
    heading.setPointerCapture(event.pointerId);
  });
  heading.addEventListener("pointermove", event => {
    if (!moving) return;
    panelPosition = { left: event.clientX - moving.x, top: event.clientY - moving.y };
    position();
  });
  heading.addEventListener("lostpointercapture", () => { moving = null; });

  function invalidateMedia() {
    lookup?.abort();
    lookup = null;
    basis = descriptor = lookupError = playhead = null;
    frameRequest = null;
    scrubbing = false;
    player.clear();
  }

  function close(restoreFocus = true) {
    const prior = selected;
    selected = null;
    gesture = null;
    onProposal?.(null);
    wordDrag = wordKeyProposal = focusWordEdge = null;
    showFullTranscript = false;
    pending = false;
    moving = panelPosition = null;
    invalidateMedia();
    root.style.removeProperty("width");
    root.style.removeProperty("height");
    root.style.removeProperty("max-width");
    root.hidden = true;
    if (!restoreFocus || !prior) return;
    if (prior.opener) prior.opener.focus();
    else if (onClose) onClose(prior);
    else cardFor(prior)?.querySelector("[data-inspect-footage], [data-preview-research-source]")?.focus();
  }

  const whole = () => interval?.start === interval?.min && interval?.end === interval?.max;
  const ready = () => Boolean(descriptor?.bound && interval && basis && !pending);
  const trimReady = () => ready() && !occurrence?.playbackOnly && (!canTrim || canTrim(basis));
  const overlapsRange = (entry, start, end) => entry.startFrame < end && entry.endFrame > start;
  const overlapsSaved = entry => overlapsRange(entry, interval.start, interval.end);
  function writeCardTiming(card, timing, bounds) {
    const summary = card?.querySelector(".visual-card__source-transcript");
    if (!summary || !timing) return;
    const entries = timing.entries.filter(entry => overlapsRange(entry, bounds.start, bounds.end));
    summary.textContent = entries.map(entry => entry.text).join(" ") ||
      (timing.precision === "word" ? "No timed words in the selected range." : "No timed captions in the selected range.");
    summary.title = timing.precision === "cue" ? "Approximate excerpt from caption timing" : "Words in this occurrence’s saved range";
  }

  function renderCardExcerpt() {
    const timing = descriptor?.transcriptTiming;
    if (!selected || !interval || !timing) return;
    writeCardTiming(cardFor(selected), timing, interval);
  }

  function highlightWord() {
    for (const span of transcript.querySelectorAll("[data-occurrence-word]")) {
      span.toggleAttribute("data-occurrence-playing-word",
        playhead != null && Number(span.dataset.activeStart) <= playhead && playhead < Number(span.dataset.end));
    }
  }

  function bracket(edge) {
    const button = make(root.ownerDocument, "button", "occurrence-footage__word-bracket", edge === "in" ? "⟦" : "⟧");
    button.type = "button";
    button.dataset.occurrenceWordEdge = edge;
    button.setAttribute("aria-label", edge === "in" ? "Transcript in bracket" : "Transcript out bracket");
    button.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight Home End Enter Space Escape");
    return button;
  }

  function renderExcerpt() {
    const pin = occurrence.snapshot;
    const plain = plainResearchCard(pin);
    if (plain) {
      fullTranscript.hidden = true;
      transcript.textContent = plain.words;
      timingNote.textContent = "";
      return;
    }
    const fullText = pin.englishText || pin.loggedSelection.text || "No saved transcript";
    const timing = descriptor?.transcriptTiming;
    fullTranscript.hidden = !timing || !interval || openTrim && timing.precision === "word";
    fullTranscript.textContent = showFullTranscript ? "Show trimmed transcript" : "Show full transcript";
    if (!timing || !interval) {
      const result = excerpt(null, pin.loggedSelection.exportStartMs, pin.loggedSelection.exportEndMs, fullText);
      transcript.textContent = result.text;
      timingNote.textContent = `${result.note} Showing the full transcript.`;
      return;
    }
    const selectedEntries = timing.entries.filter(overlapsSaved);
    if (timing.precision === "cue" || (showFullTranscript && !openTrim)) {
      const body = [
        selectedEntries.some(entry => entry.startFrame < interval.start) ? "…" : "",
        ...selectedEntries.map(entry => entry.text),
        selectedEntries.some(entry => entry.endFrame > interval.end) ? "…" : "",
      ].filter(Boolean).join(" ");
      transcript.textContent = showFullTranscript ? fullText : body || "No timed captions in the selected range.";
      timingNote.textContent = showFullTranscript ? "" : "Approximate excerpt from caption timing.";
      return;
    }
    const entries = openTrim ? timing.entries : selectedEntries;
    if (!entries.length) {
      transcript.textContent = "No timed words in the selected range.";
      timingNote.textContent = "";
      return;
    }
    const first = selectedEntries[0];
    const last = selectedEntries.at(-1);
    const nodes = [];
    for (const entry of entries) {
      if (openTrim && entry === first) nodes.push(bracket("in"));
      const word = make(root.ownerDocument, "button", "occurrence-footage__word", entry.text);
      word.type = "button";
      word.dataset.occurrenceWord = "";
      word.dataset.start = String(entry.startFrame);
      word.dataset.activeStart = String(entry.activeStartFrame);
      word.dataset.end = String(entry.endFrame);
      word.toggleAttribute("data-occurrence-word-outside", openTrim && !overlapsSaved(entry));
      nodes.push(word);
      if (openTrim && entry === last) nodes.push(bracket("out"));
      nodes.push(" ");
    }
    if (openTrim && !first) nodes.unshift(bracket("in"), bracket("out"), " ");
    transcript.replaceChildren(...nodes);
    const sharedBoundary = entries.some((entry, index) => index > 0 &&
      (entry.startFrame === entries[index - 1].startFrame || entry.endFrame === entries[index - 1].endFrame));
    timingNote.textContent = !openTrim ? "" : sharedBoundary
      ? "Words on the same source frame share a trim boundary."
      : "Transcript brackets adjust the trim by word.";
    highlightWord();
    if (focusWordEdge) {
      transcript.querySelector(`[data-occurrence-word-edge="${focusWordEdge}"]`)?.focus({ preventScroll: true });
      focusWordEdge = null;
    }
  }

  fullTranscript.addEventListener("click", () => {
    showFullTranscript = !showFullTranscript;
    renderExcerpt();
  });

  function renderTransport() {
    const enabled = ready();
    const plain = plainResearchCard(occurrence?.snapshot);
    play.disabled = plain ? !basis || !owner() || !plain.hasLocalPreview : !enabled;
    replay.hidden = !enabled;
    previous.setAttribute("aria-disabled", String(!enabled || frameRequest !== null || (playhead ?? interval?.min) <= interval?.min));
    next.setAttribute("aria-disabled", String(!enabled || frameRequest !== null || (playhead ?? interval?.min) >= interval?.max - 1));
    scrub.disabled = !enabled;
    setIn.disabled = !trimReady() || playhead == null || playhead >= interval?.end || playhead === interval?.start;
    setOut.disabled = !trimReady() || playhead == null || playhead <= interval?.start || playhead === interval?.end;
    if (interval) {
      scrub.min = String(interval.min);
      scrub.max = String(interval.max - 1);
      if (!scrubbing) scrub.value = String(playhead ?? interval.min);
    }
    find("playhead").textContent = playhead == null ? "" : `Frame ${playhead}`;
  }

  function resetInputs() {
    if (!interval) return;
    inputIn.min = String(interval.min);
    inputIn.max = String(interval.max);
    inputOut.min = String(interval.min);
    inputOut.max = String(interval.max);
    inputIn.value = String(interval.start);
    inputOut.value = String(interval.end);
    inputIn.setAttribute("aria-valuetext", `Source frame ${interval.start}`);
    inputOut.setAttribute("aria-valuetext", `Source frame ${interval.end}, exclusive`);
    drawSelection(interval.start, interval.end);
  }

  function drawSelection(start, end) {
    const span = interval.max - interval.min;
    selectionRail.style.setProperty("--selected-start", `${(start - interval.min) / span * 100}%`);
    selectionRail.style.setProperty("--selected-end", `${(end - interval.min) / span * 100}%`);
  }

  function render() {
    const editable = trimReady();
    const currentOwner = owner();
    const plain = plainResearchCard(occurrence.snapshot);
    renderTransport();
    renderCardExcerpt();
    renderPlayLabel();
    toggle.textContent = openTrim ? "Hide trim" : "Trim";
    find("preview-title").textContent = plain?.title ?? occurrence.snapshot.video.title;
    find("preview-range").textContent = plain ? "Saved clip · " + plain.range : openTrim ? "Full logged cut" : "Saved occurrence";
    rangeLabel.textContent = plain ? "" : interval ?
      `Frames ${interval.start}–${interval.end} (end exclusive) · Logged ${interval.min}–${interval.max}` :
      "This occurrence has no saved frame range.";
    controls.hidden = !openTrim || !interval;
    toggle.hidden = !!plain || !!occurrence.playbackOnly;
    toggle.disabled = !interval || toggle.hidden;
    bindButton.hidden = !!occurrence.playbackOnly || !currentOwner || Boolean(interval) ||
      !(descriptor?.bindable || lookupError?.body?.bindable);
    bindButton.disabled = pending || !basis;
    inputIn.disabled = inputOut.disabled = !editable;
    if (canTrim) for (const bracket of transcript.querySelectorAll("[data-occurrence-word-edge]")) bracket.disabled = !editable;
    reset.disabled = !editable || whole();
    clearOut.disabled = !editable || interval?.end === interval?.max;
    find("anchor-note").hidden = !occurrence.fixedNarration;
  }

  function renderPlayLabel() {
    play.textContent = playing ? "Pause" : plainResearchCard(occurrence?.snapshot) ? "Play source preview" :
      openTrim ? "Play logged cut" : "Play saved range";
  }

  function preparePlayback() {
    const plain = plainResearchCard(occurrence.snapshot);
    if (plain) {
      status.textContent = !plain.hasLocalPreview || !owner() ? "Playback unavailable here." :
        basis ? "" : "Finish saving before opening the source preview.";
    } else if (basis && owner()) void describe(basis);
    else status.textContent = pending ? "" : owner() ?
      "Finish saving before inspecting verified media." : "Verified playback is unavailable for this placement.";
  }

  async function describe(current) {
    const started = new AbortController();
    lookup = started;
    status.textContent = "Checking verified media…";
    try {
      const result = await mediaRequest(current, owner(), "describe", { signal: started.signal });
      if (lookup !== started) return;
      descriptor = result;
      renderExcerpt();
      status.textContent = descriptor.bound ? "" : descriptor.bindable ?
        "Bind verified media to play or trim this occurrence." :
        "Verified media binding is unavailable for this placement.";
    } catch (error) {
      if (lookup !== started) return;
      lookupError = error;
      status.textContent = mediaUnavailable(error);
    }
    render();
  }

  function update() {
    observeCards();
    if (!selected) return;
    const current = getDocument();
    if (current?.projectId !== model?.projectId) { close(false); return; }
    const nextBasis = getBasis();
    if (current !== model || basis?.revision !== nextBasis?.revision || basis?.digest !== nextBasis?.digest) {
      const nextOccurrence = occurrenceFor(current, selected.rowId, selected.placementId, Boolean(selected.opener));
      if (!nextOccurrence?.snapshot) { close(false); return; }
      model = current;
      occurrence = nextOccurrence;
      interval = boundInterval(occurrence.owner);
      gesture = null;
      wordDrag = null;
      if (wordKeyProposal) feedback.textContent = "";
      wordKeyProposal = null;
      onProposal?.(null);
      invalidateMedia();
      basis = nextBasis;
      resetInputs();
      renderExcerpt();
      preparePlayback();
    }
    render();
  }

  function show(rowId, placementId, trim = false, opener = null) {
    close(false);
    const current = getDocument();
    occurrence = occurrenceFor(current, rowId, placementId, Boolean(opener));
    if (!occurrence?.snapshot) return;
    openTrim = trim && !occurrence.playbackOnly && !plainResearchCard(occurrence.snapshot);
    selected = { rowId, placementId, opener };
    root.hidden = false;
    toggle.setAttribute("aria-expanded", String(openTrim));
    feedback.textContent = "";
    model = current;
    interval = boundInterval(occurrence.owner);
    basis = getBasis();
    preparePlayback();
    resetInputs();
    renderExcerpt();
    render();
    position();
    (toggle.disabled ? find("preview-close") : toggle).focus();
  }

  async function playback(action, frame) {
    const plain = plainResearchCard(occurrence?.snapshot);
    if (plain ? action !== "saved" || !basis || !owner() || !plain.hasLocalPreview : !ready()) return;
    const target = selected;
    const savedBasis = basis;
    const bounds = plain ? null : action === "saved" ? interval : { start: interval.min, end: interval.max };
    const stepping = action === "frame" ? Symbol() : null;
    frameRequest = stepping;
    try {
      await player.load(action, bounds, descriptor?.sourceFrameMap.decodedPackageFrameRate, frame);
    } catch (error) {
      if (selected === target && basis === savedBasis) {
        status.textContent = mediaUnavailable(error, Boolean(plain));
      }
    } finally {
      if (stepping !== null && frameRequest === stepping) {
        frameRequest = null;
        renderTransport();
      }
      if (selected === target) position();
    }
  }
  play.addEventListener("click", () => {
    if (!player.toggle()) void playback(openTrim ? "logged" : "saved");
  });
  replay.addEventListener("click", () => void playback(openTrim ? "logged" : "saved"));
  find("preview-close").addEventListener("click", () => close());
  for (const [button, step] of [[previous, -1], [next, 1]]) {
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-disabled") === "false") void playback("frame", (playhead ?? interval.min) + step);
    });
  }
  scrub.addEventListener("pointerdown", () => { scrubbing = true; });
  scrub.addEventListener("pointerup", () => { scrubbing = false; });
  scrub.addEventListener("pointercancel", () => { scrubbing = false; renderTransport(); });
  scrub.addEventListener("change", () => {
    scrubbing = false;
    void playback("frame", Number(scrub.value));
  });
  // Space or Enter on the rail decodes its current frame, including frame zero.
  scrub.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void playback("frame", Number(scrub.value));
    }
  });
  toggle.addEventListener("click", () => {
    if (occurrence?.playbackOnly) return;
    openTrim = !openTrim;
    gesture = null;
    wordDrag = wordKeyProposal = null;
    onProposal?.(null);
    feedback.textContent = "";
    player.clear();
    frameRequest = null;
    scrubbing = false;
    playhead = null;
    toggle.setAttribute("aria-expanded", String(openTrim));
    resetInputs();
    renderExcerpt();
    render();
    position();
  });

  bindButton.addEventListener("click", async () => {
    if (!basis || pending || !owner() || occurrence?.playbackOnly) return;
    const target = selected;
    pending = true;
    feedback.textContent = "Binding verified footage…";
    try {
      const ok = await bind(basis, owner());
      if (selected === target) feedback.textContent = ok ? "Verified footage bound." : "The binding could not be saved.";
    } catch (error) {
      if (selected === target) feedback.textContent = mediaUnavailable(error);
    } finally {
      if (selected === target) { pending = false; update(); }
    }
  });

  const begin = () => {
    clearWordKeyProposal();
    if (!gesture && trimReady()) gesture = basis;
  };
  function announceProposal(command, proof = basis) {
    if (!command || !selected || !openTrim || !trimReady() || proof !== basis || getDocument() !== model) {
      onProposal?.(null); return;
    }
    const start = command.edge === "reset" ? interval.min : command.startFrame;
    const end = command.edge === "reset" ? interval.max : command.endFrame;
    onProposal?.(start === interval.start && end === interval.end ? null :
      { basis: proof, interval: { ...interval }, command: { ...command, ...owner() } });
  }
  async function apply(command, proof) {
    clearWordKeyProposal();
    if (!selected || !proof || basis !== proof || !trimReady() || getDocument() !== model) {
      onProposal?.(null);
      resetInputs();
      return;
    }
    announceProposal(command, proof);
    const target = selected;
    const focused = root.contains(root.ownerDocument.activeElement);
    focusWordEdge = root.ownerDocument.activeElement?.dataset?.occurrenceWordEdge ?? null;
    pending = true;
    feedback.textContent = "Saving trim…";
    render();
    if (focused && !root.contains(root.ownerDocument.activeElement)) toggle.focus();
    try {
      const ok = await commit(proof, { kind: "trim_research_clip", ...owner(), ...command });
      if (selected === target) feedback.textContent = ok ? "Trim updated." : "Trim not applied. Reopen or finish saving the script.";
    } finally {
      if (selected === target) { onProposal?.(null); pending = false; resetInputs(); update(); position(); }
    }
  }

  function setAtPlayhead(edge) {
    if (!openTrim || !trimReady() || playhead == null) return;
    const startFrame = edge === "in" ? playhead : interval.start;
    const endFrame = edge === "out" ? playhead : interval.end;
    if (startFrame < endFrame && (startFrame !== interval.start || endFrame !== interval.end)) {
      void apply({ edge: "range", startFrame, endFrame }, basis);
    }
  }
  setIn.addEventListener("click", () => setAtPlayhead("in"));
  setOut.addEventListener("click", () => setAtPlayhead("out"));
  for (const input of [inputIn, inputOut]) {
    input.addEventListener("pointerdown", begin);
    input.addEventListener("keydown", event => {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) begin();
    });
    input.addEventListener("input", () => {
      if (!gesture) { resetInputs(); return; }
      input.value = String(input === inputIn ? Math.min(Number(input.value), interval.end - 1) :
        Math.max(Number(input.value), interval.start + 1));
      input.setAttribute("aria-valuetext", `Source frame ${input.value}${input === inputOut ? ", exclusive" : ""}`);
      drawSelection(Number(inputIn.value), Number(inputOut.value));
      feedback.textContent = `Proposed frames ${inputIn.value}–${inputOut.value} (not yet saved)`;
      announceProposal({ edge: "range", startFrame: Number(inputIn.value), endFrame: Number(inputOut.value) }, gesture);
    });
    const cancel = () => {
      if (gesture) feedback.textContent = "";
      gesture = null;
      onProposal?.(null);
      resetInputs();
    };
    input.addEventListener("pointercancel", cancel);
    input.addEventListener("blur", cancel);
    input.addEventListener("keyup", () => { if (gesture) cancel(); });
    input.addEventListener("change", () => {
      const proof = gesture;
      gesture = null;
      const startFrame = Number(inputIn.value), endFrame = Number(inputOut.value);
      if (interval && (startFrame !== interval.start || endFrame !== interval.end)) {
        void apply({ edge: "range", startFrame, endFrame }, proof);
      } else onProposal?.(null);
    });
  }
  reset.addEventListener("click", () => void apply({ edge: "reset" }, basis));
  clearOut.addEventListener("click", () => void apply({
    edge: "range", startFrame: interval.start, endFrame: interval.max,
  }, basis));
  if (onProposal) {
    const immediate = [
      [setIn, () => playhead == null ? null : wordProposal("in", playhead)],
      [setOut, () => playhead == null ? null : wordProposal("out", playhead)],
      [reset, () => ({ edge: "reset" })],
      [clearOut, () => interval && ({ edge: "range", startFrame: interval.start, endFrame: interval.max })],
    ];
    for (const [button, command] of immediate) {
      const preview = () => { if (!wordKeyProposal && !button.disabled) announceProposal(command()); };
      const clear = () => { if (!wordKeyProposal) onProposal(null); };
      button.addEventListener("pointerenter", preview);
      button.addEventListener("focus", preview);
      button.addEventListener("pointerleave", clear);
      button.addEventListener("blur", clear);
    }
  }
  function wordProposal(edge, frame) {
    if (!interval) return null;
    const startFrame = edge === "in" ? frame : interval.start;
    const endFrame = edge === "out" ? frame : interval.end;
    return interval.min <= startFrame && startFrame < endFrame && endFrame <= interval.max
      ? { edge: "range", startFrame, endFrame } : null;
  }

  transcript.addEventListener("click", event => {
    const word = event.target.closest("[data-occurrence-word]");
    if (!word || !ready()) return;
    const min = openTrim ? interval.min : interval.start;
    const max = openTrim ? interval.max : interval.end;
    const first = Number(word.dataset.activeStart);
    const frame = first < Number(word.dataset.end) ? first : Number(word.dataset.start);
    void playback("frame", Math.max(min, Math.min(max - 1, frame)));
  });

  function drawWordProposal(edge, proposal, target) {
    const start = proposal?.startFrame ?? interval.start;
    const end = proposal?.endFrame ?? interval.end;
    for (const word of transcript.querySelectorAll("[data-occurrence-word]")) {
      word.toggleAttribute("data-occurrence-word-outside",
        !overlapsRange({ startFrame: Number(word.dataset.start), endFrame: Number(word.dataset.end) }, start, end));
      word.toggleAttribute("data-occurrence-proposed-in", word === target && edge === "in");
      word.toggleAttribute("data-occurrence-proposed-out", word === target && edge === "out");
    }
    transcript.toggleAttribute("data-occurrence-word-drag", Boolean(target));
    drawSelection(start, end);
  }

  function clearWordKeyProposal() {
    if (!wordKeyProposal) return;
    wordKeyProposal = null;
    feedback.textContent = "";
    drawWordProposal(null, null, null);
    onProposal?.(null);
  }

  transcript.addEventListener("focusout", clearWordKeyProposal);
  transcript.addEventListener("keydown", event => {
    const edge = event.target.dataset.occurrenceWordEdge;
    const timing = descriptor?.transcriptTiming;
    if (!edge || !openTrim || !trimReady() || gesture || timing?.precision !== "word") return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (wordKeyProposal?.edge === edge) {
        const { command, proof } = wordKeyProposal;
        void apply(command, proof);
      }
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const saved = edge === "in" ? interval.start : interval.end;
    const current = wordKeyProposal?.frame ?? saved;
    const frames = [...new Set(timing.entries.map(entry => edge === "in" ? entry.startFrame : entry.endFrame))]
      .filter(frame => wordProposal(edge, frame)).sort((a, b) => a - b);
    const frame = event.key === "Home" ? frames[0] : event.key === "End" ? frames.at(-1) :
      event.key === "ArrowLeft" ? frames.findLast(value => value < current) : frames.find(value => value > current);
    if (frame === undefined || frame === current) return;
    if (frame === saved) {
      clearWordKeyProposal();
      return;
    }
    const command = wordProposal(edge, frame);
    wordKeyProposal = { edge, frame, command, proof: basis };
    drawWordProposal(edge, command, null);
    announceProposal(command);
    feedback.textContent = `Proposed frames ${command.startFrame}–${command.endFrame}. Press Enter to apply or Escape to cancel.`;
  });

  transcript.addEventListener("pointerdown", event => {
    const edge = event.target.dataset.occurrenceWordEdge;
    if (!edge || event.button !== 0 || !openTrim || !trimReady()) return;
    begin();
    if (!gesture) return;
    event.target.focus({ preventScroll: true });
    event.target.setPointerCapture(event.pointerId);
    wordDrag = { edge, proposal: null };
  });
  transcript.addEventListener("pointermove", event => {
    if (!wordDrag || !gesture) return;
    const word = root.ownerDocument.elementFromPoint(event.clientX, event.clientY)?.closest("[data-occurrence-word]");
    if (!word || !transcript.contains(word)) return;
    const frame = Number(wordDrag.edge === "in" ? word.dataset.start : word.dataset.end);
    wordDrag.proposal = wordProposal(wordDrag.edge, frame);
    drawWordProposal(wordDrag.edge, wordDrag.proposal, wordDrag.proposal ? word : null);
    announceProposal(wordDrag.proposal, gesture);
    if (!wordDrag.proposal) { feedback.textContent = ""; return; }
    const { startFrame, endFrame } = wordDrag.proposal;
    feedback.textContent = `Proposed frames ${startFrame}–${endFrame}`;
  });
  transcript.addEventListener("pointerup", () => {
    const proof = gesture;
    const proposed = wordDrag?.proposal;
    if (!wordDrag) return;
    gesture = wordDrag = null;
    drawWordProposal(null, null, null);
    resetInputs();
    if (proposed && (proposed.startFrame !== interval.start || proposed.endFrame !== interval.end)) void apply(proposed, proof);
    else onProposal?.(null);
  });
  transcript.addEventListener("pointercancel", () => {
    if (!wordDrag) return;
    gesture = wordDrag = null;
    onProposal?.(null);
    feedback.textContent = "";
    drawWordProposal(null, null, null);
    resetInputs();
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (wordKeyProposal) clearWordKeyProposal();
      else if (gesture) {
        if (wordDrag) drawWordProposal(null, null, null);
        gesture = wordDrag = null;
        onProposal?.(null);
        feedback.textContent = "";
        resetInputs();
      }
      else close();
    } else if (openTrim && !event.altKey && !event.ctrlKey && !event.metaKey &&
        ["i", "o"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      setAtPlayhead(event.key.toLowerCase() === "i" ? "in" : "out");
    }
  });
  return { show, close, update, position,
    showStashed(rowId, opener) { show(rowId, rowId, false, opener); },
    closeStashed() { if (selected?.opener) close(false); },
    observeCards(editor) { observeCards(editor, true); }, dispose() {
    close(false); cardScope?.controller.abort(); cardObserver.disconnect();
    win.removeEventListener("resize", position);
  } };
}
