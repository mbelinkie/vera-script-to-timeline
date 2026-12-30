import { renderTakesGrid, takesElement } from "./presenter-takes-grid.js";
import { tokenAtPoint, wordElement } from "./narration-region.js";
import { syncPresenterTakesToolbar } from "./z11-row2.js";
import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { presenterFramingScale } from "./presenter-row-plan.js";
import { createPresenterRowPlayer } from "./presenter-row-player.js";
import { cutCaption, renderCutDock } from "./presenter-cut-dock.js";
import { issueName, pickupControls, reviewDock, rowWhileEditing, takesReview, visibleIssues } from "./presenter-takes-review.js";
import { mountRecordings } from "./z82-recordings.js";

const BUTTON = "[data-takesbtn]";
const ROW = '[data-rowband][data-z20-row-kind="narration"]';
const DEFAULT_WIDTH = 404;
const MIN_WIDTH = 340;
const STALE = "The script has changed. Return to the script and reopen Presenter takes once it is saved.";
const UPDATED = "The script changed elsewhere. Presenter takes are up to date.";
const HIGHLIGHT = "presenter-takes-selection";
const cutLabel = cut => (cut.jumpCut === "warns" ? "Jump cut " : "Join ") + cutCaption(cut);
const WARNING = "presenter-takes-warning";
const PICKUP = "presenter-takes-pickup";
const PICKED_PICKUP = "presenter-takes-picked-pickup";
const KEEP_GRID = Symbol("preserve take selection");

export default {
  id: "z81-presenter-takes",
  persistOnScriptRemount: true,
  styleOrder: 181,
  styles: ["presenter-takes.css", "z82-recordings.css"],
  mount(ctx) {
    const { frame, document, savedProject: saved } = ctx;
    const view = document.defaultView;
    const button = () => frame.querySelector(BUTTON);
    const body = () => document.getElementById("next-body-row");
    const scroller = () => document.getElementById("next-page-scroller");
    if (!view || !body() || !button()) return;
    const add = (tag, className, text) => takesElement(document, tag, className, text);
    const bar = add("div", "takes-bar");
    bar.id = "next-presenter-takes";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Presenter takes");
    const status = add("span", "takes-bar-status");
    status.setAttribute("role", "status");
    const attention = add("span", "takes-recordings-attention");
    attention.hidden = true;
    const done = add("button", "takes-done", "Done");
    done.type = "button";
    const listeners = new AbortController();
    const review = takesReview(document, {
      go: goToSentence, numberOf: rowId => rowViews.get(rowId)?.number,
      signal: listeners.signal,
    });
    bar.append(add("strong", "", "Presenter takes"), status, review.pickups, attention, review.issues, done);

    const panel = add("section", "takes-panel");
    panel.setAttribute("aria-label", "Takes panel");
    const divider = add("div", "takes-divider");
    divider.tabIndex = 0;
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-orientation", "vertical");
    divider.setAttribute("aria-label", "Resize the takes panel");
    const content = add("div", "takes-content");
    panel.append(divider, content);

    let request, result, selected, openedAt, previousScroll, width = DEFAULT_WIDTH;
    let rowLifetime, selection, player, writing = false, refreshing = false;
    let rowInHand, passage, activeSentence, noteTimer, pendingNote, deferredRefresh, closing = false;
    let recordingsChanged = false, openCut, cutUndo, coverNotice;
    const addedCovers = new Set();
    const recordings = mountRecordings(ctx, { bar, body, done, before: review.issues, back: () => void finish(),
      reloadTakes: () => { recordingsChanged = true; refreshRecordings(); }, refreshRows });
    const controls = new Map();
    const rowViews = new Map();
    const noteDrafts = new Map();
    const composingNote = () => content.querySelector("[data-takes-composing]");
    const hasDraftNotes = () => [...noteDrafts.values()].some(draft => !draft.conflicted);
    ctx.trackUnsavedChanges(() => noteDrafts.size > 0 || !!composingNote());
    const inert = new Set();
    const restoreProse = [];
    const framingLabels = [];
    const framingSplits = [];
    const selectionSplits = [];
    const editor = () => canEditAuthoring(scriptPageRole(ctx.savedProject));
    const writable = () => editor() && ctx.edits?.writable;
    const script = () => {
      const state = ctx.edits?.state();
      return state ? { ...state, ready: state.settled === true && state.save === "saved" && !state.restoreLocked }
        : { ...(ctx.savedProject?.head ?? saved.head), ready: true };
    };
    const stillCurrent = () => {
      const current = script();
      return openedAt && current.ready && current.revision === openedAt.revision && current.digest === openedAt.digest;
    };
    const matches = (head, stamp) => stamp?.revision === head.revision && stamp?.digest === head.digest &&
      stamp?.documentId === head.document.id;
    const path = "/authoring/projects/" + saved.project.projectId + "/presenter-recordings/takes";
    function read(basis, scope, signal) {
      const query = new URLSearchParams({ expectedRevision: basis.revision, ...scope });
      return view.fetch(path + "?" + query, { headers: { ...saved.requestHeaders }, credentials: "same-origin",
        cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
    }
    function sentenceRange(prose, row, from, to, splits) {
      if (!prose || !from || !to || !view.Highlight) return;
      const first = wordElement(prose, row.sentences.find(line => line.sentence === from).startTokenId, splits);
      const last = wordElement(prose, row.sentences.find(line => line.sentence === to).endTokenId, splits);
      if (!first || !last) return;
      const words = document.createRange();
      words.setStartBefore(first);
      words.setEndAfter(last);
      return words;
    }
    const pickupAt = (rowId, sentence, id) => result?.edit.pickups.find(item =>
      item.rowId === rowId && item.sentences.includes(sentence) && (id === undefined || item.id === id));
    function highlight(node, row, range) {
      view.CSS.highlights?.delete(HIGHLIGHT);
      view.CSS.highlights?.delete(PICKED_PICKUP);
      for (const undo of selectionSplits.splice(0).reverse()) undo();
      if (!range) return;
      const prose = node.querySelector("[data-prose]");
      const words = sentenceRange(prose, row, range.from, range.to, selectionSplits);
      if (!words) return;
      const highlightName = range.from === range.to && pickupAt(row.rowId, range.from) ? PICKED_PICKUP : HIGHLIGHT;
      const paint = new view.Highlight(words);
      paint.priority = 2;
      view.CSS.highlights?.set(highlightName, paint);
      return words;
    }
    function revealPassage(passage) {
      if (!passage) return;
      const scroll = scroller(), floating = body().querySelector(".takes-player");
      if (!floating) return;
      const words = passage.getBoundingClientRect();
      const top = scroll.getBoundingClientRect().top + 12;
      const bottom = floating.getBoundingClientRect().top - 12;
      if (words.top < top) scroll.scrollTop += words.top - top;
      else if (words.bottom > bottom) scroll.scrollTop += Math.min(words.top - top, words.bottom - bottom);
    }
    function clearSelection() {
      rowLifetime?.abort();
      player?.close(false);
      selection?.dispose();
      selection = null;
      activeSentence = null;
      highlight();
    }
    function disable(node) {
      if (node && !node.inert) {
        node.inert = true;
        inert.add(node);
      }
    }
    function clearRows() {
      clearSelection();
      view.CSS.highlights?.delete(WARNING);
      view.CSS.highlights?.delete(PICKUP);
      recordings?.clearRows();
      delete frame.dataset.takesRows;
      delete frame.dataset.takesEditable;
      panel.remove();
      for (const [node, control] of controls) {
        delete node.dataset.takesSelected;
        control.parentElement.remove();
      }
      controls.clear();
      for (const { node, tooltip } of rowViews.values()) {
        const prose = node.querySelector("[data-prose]");
        if (tooltip === null) prose?.removeAttribute("title");
        else prose?.setAttribute("title", tooltip);
      }
      rowViews.clear();
      for (const node of inert) node.inert = false;
      inert.clear();
      for (const label of framingLabels.splice(0)) label.remove();
      for (const undo of framingSplits.splice(0).reverse()) undo();
      for (const restore of restoreProse.splice(0)) restore();
      syncPresenterTakesToolbar(frame);
    }
    function close(restoreFocus = true) {
      if (!openedAt) return;
      request?.abort();
      const covers = restoreFocus ? result?.edit.cuts.flatMap(cut => cut.cover?.toFill && addedCovers.has(cut.cover.payloadId)
        ? [cut.cover.payloadId] : []) ?? [] : [];
      openedAt = result = selected = openCut = cutUndo = null;
      addedCovers.clear();
      passage = rowInHand = null;
      closing = false;
      deferredRefresh = null;
      view.clearTimeout(noteTimer);
      noteDrafts.clear();
      review.render(null);
      attention.hidden = true;
      recordingsChanged = false;
      const hadRows = controls.size > 0;
      bar.remove();
      clearRows();
      recordings?.close();
      frame.style.removeProperty("--takes-width");
      if (hadRows && scroller()) scroller().scrollTop = previousScroll;
      if (restoreFocus) button()?.focus({ preventScroll: true });
      showCoverNotice(covers);
    }
    function notice(message) {
      if (controlledNote()) {
        status.textContent = message;
        return;
      }
      const restore = controls.size && (panel.contains(document.activeElement) ||
        [...controls.values()].includes(document.activeElement));
      const hadRows = controls.size > 0;
      result = null;
      review.render(null);
      clearRows();
      recordings?.resetRows();
      if (hadRows && scroller()) scroller().scrollTop = previousScroll;
      status.textContent = message;
      if (restore) done.focus({ preventScroll: true });
    }
    const controlledNote = () => result && (noteDrafts.size || composingNote());
    function maxWidth() {
      return Math.max(MIN_WIDTH, Math.min(600, (body()?.clientWidth ?? 1024) - 380));
    }
    function fit(next) {
      width = Math.min(maxWidth(), Math.max(MIN_WIDTH, next));
      frame.style.setProperty("--takes-width", width + "px");
      divider.setAttribute("aria-valuemin", String(MIN_WIDTH));
      divider.setAttribute("aria-valuemax", String(maxWidth()));
      divider.setAttribute("aria-valuenow", String(width));
      divider.setAttribute("aria-valuetext", width + " pixels");
    }
    divider.addEventListener("keydown", event => {
      const next = { ArrowLeft: width + 16, ArrowRight: width - 16, Home: MIN_WIDTH, End: maxWidth() }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      fit(next);
    });
    divider.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const startX = event.clientX, startWidth = width;
      divider.setPointerCapture(event.pointerId);
      const move = drag => fit(startWidth + startX - drag.clientX);
      divider.addEventListener("pointermove", move);
      divider.addEventListener("lostpointercapture", () => divider.removeEventListener("pointermove", move), { once: true });
    });
    divider.addEventListener("dblclick", () => fit(DEFAULT_WIDTH));
    done.addEventListener("click", () => void finish());

    function showCoverNotice(covers) {
      if (!covers.length) return;
      coverNotice?.remove();
      coverNotice = add("div", "takes-cover-notice");
      const message = add("span", "", covers.length + (covers.length === 1 ? " card to fill" : " cards to fill"));
      message.setAttribute("role", "status");
      const show = add("button", "takes-action", "Show");
      show.type = "button";
      show.addEventListener("click", () => {
        const card = frame.querySelector(covers.map(id => '[data-next-card-payload="' + id + '"]').join(","));
        card?.scrollIntoView({ block: "nearest" });
        (card?.querySelector("button") ?? button())?.focus();
        coverNotice?.remove();
      });
      coverNotice.append(message, show);
      body().append(coverNotice);
      const notice = coverNotice;
      view.setTimeout(() => { if (!notice.contains(document.activeElement)) notice.remove(); }, 8000);

    }

    function focusCut(cut) {
      const entry = rowViews.get(cut.rowId);
      if (!entry) return;
      passage = null;
      if (rowInHand && rowInHand !== cut.rowId) {
        rowInHand = null;
        paintReview();
      }
      openCut = cut.at;
      showRow(entry, container => container.querySelector(".takes-cut-dock button")?.focus({ preventScroll: true }));
      entry.node.scrollIntoView({ block: "nearest" });
    }

    function paintReview() {
      review.render(result.edit, rowInHand, rowViews);
      for (const { node, row, number } of rowViews.values()) {
        const { mark } = rowWhileEditing(row, rowInHand);
        controls.get(node).textContent = "Row " + number + (mark === "ok" ? " ✓" : mark === "warning" ? " !" : "");
      }
      if (!view.Highlight || !view.CSS.highlights) return;
      const warnings = new view.Highlight();
      const pickups = new view.Highlight();
      warnings.priority = 3;
      function mark(item, style) {
        const entry = rowViews.get(item.rowId);
        if (!entry) return;
        const words = sentenceRange(entry.node.querySelector("[data-prose]"), entry.row, item.sentence, item.sentence, framingSplits);
        if (words) style.add(words);
      }
      for (const issue of visibleIssues(result.edit, rowInHand)) {
        if (issue.kind === "missing" || issue.kind === "no_take_chosen") mark(issue, warnings);
      }
      for (const item of result.edit.pickups) {
        for (const sentence of item.sentences) mark({ rowId: item.rowId, sentence }, pickups);
      }
      view.CSS.highlights?.set(WARNING, warnings);
      view.CSS.highlights?.set(PICKUP, pickups);
    }

    function goToSentence(target, announcement, focusNote) {
      const entry = rowViews.get(target.rowId);
      const sentence = entry?.row.sentences.find(line => line.sentence === target.sentence);
      if (!sentence) return;
      if (rowInHand && rowInHand !== target.rowId) {
        clearSelection();
        rowInHand = null;
        paintReview();
      }
      const cut = target.kind === "jump_cut" && entry.row.cuts.find(cut =>
        target.id === JSON.stringify(["jump_cut", cut.rowId, cut.at.tokenId]));
      openCut = cut?.at ?? null;
      passage = { rowId: target.rowId, pickupId: target.kind ? undefined : target.id, startTokenId: sentence.startTokenId };
      showRow(entry, focusNote);
      const prose = entry.node.querySelector("[data-prose]");
      const word = wordElement(prose, sentence.startTokenId, framingSplits);
      (word ?? entry.node).scrollIntoView({ block: "nearest" });
      if (announcement) status.textContent = announcement() + " · Row " + entry.number + " · " +
        (target.kind ? issueName(target) : "Sentence " + target.sentence);
    }

    function showRow({ node, row: savedRow, number }, restoreFocus, gridSelection) {
      clearSelection();
      let row = rowWhileEditing(savedRow, rowInHand);
      selected = row.rowId;
      if (openCut && !row.cuts.some(cut => cut.at.tokenId === openCut.tokenId)) openCut = null;
      for (const [other, control] of controls) {
        const active = other === node;
        other.toggleAttribute("data-takes-selected", active);
        control.setAttribute("aria-pressed", String(active));
      }
      const lifetime = rowLifetime = new AbortController();
      const basis = openedAt;
      async function answers(scope, signal = lifetime.signal) {
        try {
          const response = await read(basis, scope, AbortSignal.any([signal, lifetime.signal]));
          if (signal.aborted || lifetime.signal.aborted) return;
          if (response.status === 409) { void reload(UPDATED, true); return; }
          if (!response.ok) return;
          const answer = await response.json();
          if (!matches(basis, answer.script) || !stillCurrent() || signal.aborted || lifetime.signal.aborted) return;
          if (answer.takes && result && !controlledNote() && answer.takes.catalogueRevision !== result.catalogueRevision) {
            result = answer.takes;
            for (const fresh of result.edit.rows) {
              const entry = rowViews.get(fresh.rowId);
              if (entry) entry.row = fresh;
            }
            paintReview();
            renderGrid(rowWhileEditing(rowViews.get(row.rowId).row, rowInHand));
          }
          return answer;
        } catch { /* The menu explains when the cuts couldn't be checked. */ }
      }
      async function save(command, label, focus) {
        const at = pendingNote ? await afterNote(basis) : basis;
        if (at) return saveChoice(at, command, label, focus);
      }
      let playRow, lastSentence, lastTake, ring, head, dockLifetime, previewButton;
      const playLabel = "Play row " + number;
      function position(moment, fraction, range, take) {
        if (!moment && range) revealPassage(selection?.audition({ ...range, takeId: take.takeId }));
        if (moment?.sentence !== lastSentence || moment?.takeId !== lastTake || !moment) {
          ring?.removeAttribute("data-takes-playing");
          head?.style.removeProperty("--takes-playhead");
          head = ring = null;
          lastSentence = moment?.sentence;
          lastTake = moment?.takeId;
          if (moment) activeSentence = { sentence: lastSentence, takeId: lastTake };
          if (moment && !range) revealPassage(highlight(node, row, { from: lastSentence, to: lastSentence }));
          if (moment && lastTake) {
            ring = [...content.querySelectorAll("td[data-takes-take]")].find(cell =>
              cell.dataset.takesTake === lastTake && Number(cell.dataset.takesSentence) === lastSentence);
            ring?.setAttribute("data-takes-playing", "");
          }
          if (moment && !range) head = [...content.querySelectorAll(".takes-strip td")].find(cell => {
            const from = Number(cell.dataset.takesSentence);
            return from <= lastSentence && lastSentence < from + cell.colSpan;
          });
        }
        if (head) {
          const offset = (lastSentence - Number(head.dataset.takesSentence) + fraction) / head.colSpan;
          head.style.setProperty("--takes-playhead", offset * 100 + "%");
        }
      }
      function resetPreviewButton() {
        if (!previewButton) return;
        previewButton.textContent = "▶ Preview";
        previewButton.setAttribute("aria-label", "Preview");
        previewButton = null;
      }
      function play(change) {
        if (previewButton && change.source === previewButton) { player?.close(); return; }
        resetPreviewButton();
        if (change.source?.hasAttribute("data-cut-preview")) {
          previewButton = change.source;
          previewButton.textContent = "■ Previewing";
          previewButton.setAttribute("aria-label", "Stop preview");
        }
        if (change.kind === "current" && playRow.hasAttribute("data-stopping")) { player?.close(); return; }
        if (!player) {
          player = createPresenterRowPlayer({ host: body(), path: path.replace(/\/takes$/u, ""),
            headers: saved.requestHeaders, row, number, result, answers, save, onPosition: position,
            onClose(source) {
              player = null;
              if (lifetime.signal.aborted) return;
              resetPreviewButton();
              position(null);
              selection?.audition(null);
              if (openCut) highlightCut();
              playRow.removeAttribute("data-stopping");
              playRow.textContent = "▶ " + playLabel;
              playRow.setAttribute("aria-label", playLabel);
              const replacement = source?.getAttribute("aria-label") === "Play suggestion" &&
                content.querySelector('[aria-label="Play suggestion"]');
              (source?.isConnected ? source : replacement || (source ? playRow : null))?.focus({ preventScroll: true });
            },
          });
        }
        if (!change.range) selection?.audition(null);
        playRow.toggleAttribute("data-stopping", change.kind === "current");
        playRow.textContent = change.kind === "current" ? "■ Stop" : "▶ " + playLabel;
        playRow.setAttribute("aria-label", change.kind === "current" ? "Stop row " + number : playLabel);
        node.scrollIntoView({ block: "start", inline: "nearest" });
        void player.start(change);
        player.focus();
      }
      function highlightCut(cut = row.cuts.find(cut => cut.at.tokenId === openCut?.tokenId)) {
        if (!cut) { highlight(); return; }
        highlight(node, row, { from: cut.betweenRows ? cut.into.sentence : cut.after.sentence, to: cut.into.sentence });
      }
      function renderDock(cut, signal) {
        dockLifetime?.abort();
        dockLifetime = new AbortController();
        const scope = AbortSignal.any([signal, dockLifetime.signal]);
        const root = path.replace(/\/takes$/u, "");
        const media = new Map();
        const dockRead = address => view.fetch(address, { headers: { ...saved.requestHeaders }, credentials: "same-origin",
          redirect: "error", signal: AbortSignal.any([scope, AbortSignal.timeout(6000)]) })
          .then(response => response.ok ? response.json() : null).catch(() => null);
        const needsCrop = cut.from?.framing === "tight" || cut.to?.framing === "tight";
        const timeline = needsCrop ? dockRead(root.replace(/\/presenter-recordings$/u, "/settings")).then(settings => {
          const [width, height] = (settings?.effective?.videoFormat?.resolution ?? "").split("x").map(Number);
          return width > 0 && height > 0 ? { width, height } : null;
        }) : null;
        const thumbnail = (video, side, before) => {
          const address = root + "/" + side.recordingId + "/preview";
          if (!media.has(address)) media.set(address, dockRead(address));
          void Promise.all([media.get(address), timeline]).then(([asset, format]) => {
            if (!asset || scope.aborted) return;
            const seconds = time => Number(time.numerator) / Number(time.denominator);
            const frame = side.frame - (before ? 1 : 0);
            if (frame < 0 || frame >= asset.frameCount) return;
            video.addEventListener("loadedmetadata", () => {
              video.currentTime = Math.max(0, (frame + 0.5) / seconds(asset.frameRate) + seconds(asset.atFrameZero.video));
            }, { once: true, signal: scope });
            const size = result.recordings.find(recording => recording.recordingId === side.recordingId)?.pictureSize;
            video.style.scale = String(presenterFramingScale(side.framing, size, format));
            video.addEventListener("seeked", () => { video.style.visibility = "visible"; }, { once: true, signal: scope });
            scope.addEventListener("abort", () => { video.removeAttribute("src"); video.load(); }, { once: true });
            video.src = address + "/video";
          });
        };
        const undo = cutUndo?.tokenId === cut.at.tokenId && cutUndo.undoEpoch === script().undoEpoch
          ? () => ctx.edits.undoAction(cutUndo.undoEpoch) : null;
        let coverWords;
        if (cut.cover?.overTheCut && cut.cover.toFill) {
          const block = basis.document?.activeDraft.blocks.find(block => block.id === row.rowId);
          const pictures = row.sentences.flatMap(sentence => sentence.pictures).filter(picture => picture.payloadId === cut.cover.payloadId);
          const first = block?.tokens?.find(token => token.id === pictures[0]?.startTokenId);
          const last = block?.tokens?.find(token => token.id === pictures.at(-1)?.endTokenId);
          if (first && last) coverWords = block.text.slice(first.startOffset, last.endOffset);
        }
        renderCutDock(content, cut, {
          thumbnail, undo, coverWords,
          close: () => {
            openCut = null;
            player?.close(false);
            renderGrid(row);
            (content.querySelector('[data-cut-token="' + cut.at.tokenId + '"]') ?? controls.get(node))?.focus({ preventScroll: true });
          },
          options: writable() ? async () => (await answers({ rowId: row.rowId, cut: cut.at.tokenId }, scope))?.repairs : null,
          changeFramingSide() {
            if (previewButton) player?.close(false);
          },
          save(command, label, source) {
            player?.close(false);
            return save(command, label, source);
          },
          play: (repair, label, source) => play({ kind: "cut", cut, repair, source,
            title: repair === "current" ? label : "Preview · " + label, label: repair === "reading" ? "Use reading through the cut" : label }),
        });
        highlightCut(cut);
      }
      let dock, restoring = false;
      const controlsFor = (sentence, takeId, pickup = pickupAt(row.rowId, sentence)) =>
        pickupControls(document, pickup, {
          editable: writable(), dock: !takeId, draft: noteDrafts.get(pickup?.id)?.text,
          toggle: source => void togglePickup(row.rowId, sentence, takeId, source, { pickupId: pickup?.id }),
          change: text => draftNote(pickup, text),
          composed() {
            if (deferredRefresh) {
              const refresh = deferredRefresh;
              deferredRefresh = null;
              queueMicrotask(refresh);
            }
            if (noteDrafts.size) scheduleNotes();
          },
        });
      let gridLifetime;
      function renderGrid(nextRow, focus, snapshot) {
        row = nextRow;
        gridLifetime?.abort();
        selection?.dispose();
        gridLifetime = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, gridLifetime.signal]);
        const previous = content.querySelector(".takes-grid-scroll");
        const scroll = previous && [previous.scrollLeft, previous.scrollTop];
        dock = null;
        const grid = renderTakesGrid(content, result, row, number, {
          editable: writable(),
          signal, play, cutLabel, cutToken: openCut?.tokenId, openCut: focusCut,
          pickupAt: sentence => pickupAt(row.rowId, sentence),
          pickupControls: controlsFor,
          highlight(range, trying) {
            const words = highlight(node, row, range);
            if (trying) return words;
            dock?.remove();
            if (range && openCut && !restoring) {
              openCut = null;
              dockLifetime?.abort();
              content.querySelector(".takes-cut-dock")?.remove();
              content.querySelector('[data-cut-token][aria-expanded="true"]')?.setAttribute("aria-expanded", "false");
            }
            activeSentence = range && range.from === range.to ? { sentence: range.from, takeId: range.takeId } : null;
            if (!restoring) {
              const line = activeSentence && row.sentences.find(line => line.sentence === activeSentence.sentence);
              passage = line && !activeSentence.takeId ? { rowId: row.rowId, sentence: line.sentence, startTokenId: line.startTokenId } : null;
            }
            if (!activeSentence || activeSentence.takeId) return;
            const { sentence } = activeSentence;
            const pickup = pickupAt(row.rowId, sentence, passage?.pickupId) ?? pickupAt(row.rowId, sentence);
            const issue = visibleIssues(result.edit, rowInHand).find(issue => issue.rowId === row.rowId &&
              issue.sentence === sentence && (issue.kind === "missing" || issue.kind === "no_take_chosen"));
            dock = reviewDock(document, issue, row, sentence, pickup, controlsFor(sentence, undefined, pickup), () => {
              dock.remove();
              passage = null;
              content.querySelector(`.takes-num[data-takes-sentence="${sentence}"] button`)?.focus();
            });
            if (dock) content.append(dock);
          },
          options: async (scope, pending = signal) => (await answers(scope, AbortSignal.any([pending, signal])))?.options,
          save,
        });
        selection = grid.selection;
        playRow = grid.playRow;
        if (scroll) content.querySelector(".takes-grid-scroll").scrollTo(...scroll);
        const cut = row.cuts.find(item => item.at.tokenId === openCut?.tokenId);
        if (cut) {
          renderDock(cut, signal);
          focus?.(content);
          return;
        }
        if (snapshot) {
          restoring = true;
          selection.restore(snapshot, focus);
          restoring = false;
          if (!snapshot.menuOpen) focus?.(content);
          return;
        }
        if (passage?.rowId !== row.rowId) return;
        const pickup = passage.pickupId && result.edit.pickups.find(item => item.id === passage.pickupId && item.rowId === row.rowId);
        const line = row.sentences.find(line => line.startTokenId === passage.startTokenId) ??
          row.sentences.find(line => pickup?.sentences.includes(line.sentence));
        if (!line) { passage = null; return; }
        restoring = true;
        const chosenTake = row.takes.find(take => take.takeId === passage.takeId && take.inUse.includes(line.sentence));
        selection.selectSentence(line.sentence, chosenTake?.takeId, focus);
        restoring = false;
        if (dock) focus?.(dock);
      }
      renderGrid(row, restoreFocus, gridSelection);
    }

    function showFraming(prose, row) {
      for (const cut of row.cuts) {
        if (cut.jumpCut !== "warns" && !(cut.cover?.overTheCut && cut.cover.toFill)) continue;
        const word = wordElement(prose, cut.at.tokenId, framingSplits);
        if (!word) continue;
        const chip = add("button", "takes-cut-chip", cut.jumpCut === "warns" ? "⚠ jump cut" : "footage to add");
        chip.type = "button";
        chip.setAttribute("aria-label", cut.jumpCut === "warns" ? cutLabel(cut) : "Footage to add");
        chip.addEventListener("click", event => { event.stopPropagation(); focusCut(cut); });
        word.before(chip);
        framingLabels.push(chip);
      }
      let previous = null;
      for (const { pictures } of row.sentences) {
        for (const picture of pictures) {
          const framing = picture.shows === "on_camera" ? picture.framing : null;
          if (framing && framing !== previous) {
            const word = wordElement(prose, picture.startTokenId, framingSplits);
            if (word) {
              const label = add("span", "takes-framing" + (picture.framingBy === "hand" && framing === "tight" ? " takes-framing-changed" : ""), framing === "tight" ? "Tight" : "Wide");
              word.before(label);
              framingLabels.push(label);
            }
          }
          previous = framing;
        }
      }
    }

    function showRows(restoreFocus, gridSelection) {
      const rowsById = new Map(result.edit.rows.map(row => [row.rowId, row]));
      const rows = [...frame.querySelectorAll("[data-rowband]")];
      const matching = recordings?.filterRows(result, rows);
      frame.dataset.takesRows = "";
      frame.toggleAttribute("data-takes-editable", !!writable());
      const visible = scroller().getBoundingClientRect();
      let first, inSight, picked, withPickup;
      for (const [index, node] of rows.entries()) {
        const row = rowsById.get(node.getAttribute("data-rowband"));
        if (!row || !node.matches(ROW) || (matching && !matching.has(row.rowId))) continue;
        const number = index + 1;
        const prose = node.querySelector("[data-prose]");
        const audio = row.sentences.every(sentence => sentence.pictures.every(picture => picture.shows !== "on_camera"));
        const selector = add("button", "takes-row-button", "Row " + number + (row.mark === "ok" ? " ✓" : row.mark === "warning" ? " !" : ""));
        selector.type = "button";
        selector.setAttribute("aria-label", "Show takes for row " + number);
        if (prose) showFraming(prose, row);
        const label = add("div", "takes-row-label");
        label.append(selector);
        if (audio) label.append(add("span", "takes-voice", "Voice-over"));
        node.querySelector("[data-leftcell]").prepend(label);
        controls.set(node, selector);
        const choice = { node, row, number, tooltip: prose?.getAttribute("title") ?? null };
        rowViews.set(row.rowId, choice);
        selector.addEventListener("click", () => {
          passage = openCut = null;
          if (rowInHand && rowInHand !== row.rowId) {
            clearSelection();
            rowInHand = null;
            paintReview();
          }
          showRow(choice);
        });
        if (row.rowId === selected) picked = choice;
        if (row.pickups) withPickup ??= choice;
        if (row.takes.length) {
          first ??= choice;
          const bounds = node.getBoundingClientRect();
          if (!inSight && bounds.bottom > visible.top && bounds.top < visible.bottom) inSight = choice;
        }
      }
      const initial = picked ?? inSight ?? first ?? withPickup;
      if (!initial) { notice("No takes match this script."); return; }
      if (rowInHand && rowInHand !== initial.row.rowId) rowInHand = null;
      // Keep the live script, but prevent its authoring controls and the covered sidebar from receiving input.
      for (const node of frame.querySelectorAll(
        "#z20-script :is(button, a, input, select, textarea, [contenteditable], [tabindex]):not(.takes-row-button, .takes-cut-chip, [data-prose]), " +
        "#next-side-panel, #next-footer, [data-stdiv]",
      )) disable(node);
      for (const prose of frame.querySelectorAll("#z20-script [data-prose][role=textbox]")) {
        const attributes = ["contenteditable", "role", "aria-label", "aria-multiline", "aria-readonly", "tabindex"];
        const saved = attributes.map(name => [name, prose.getAttribute(name)]);
        for (const name of attributes) prose.removeAttribute(name);
        restoreProse.push(() => {
          for (const [name, value] of saved) if (value !== null) prose.setAttribute(name, value);
        });
      }
      syncPresenterTakesToolbar(frame);
      body().append(panel);
      fit(!picked && initial.row.sentences.length >= 9 ? MIN_WIDTH : width);
      paintReview();
      showRow(initial, restoreFocus, gridSelection);
      if (!picked && !inSight) initial.node.scrollIntoView({ block: "nearest" });
    }

    async function load(basis, message = "", keepFocus) {
      openedAt = basis;
      recordingsChanged = false;
      request?.abort();
      const pending = request = new AbortController();
      try {
        const response = await read(basis, {}, pending.signal);
        if (pending.signal.aborted) return;
        if (response.status === 409) { notice(STALE); return; }
        if (!response.ok) throw new Error("Takes unavailable");
        const answer = await response.json();
        if (pending.signal.aborted) return;
        if (!stillCurrent() || !matches(basis, answer.script)) { notice(STALE); return; }
        if (answer.projectId !== saved.project.projectId) throw new Error("Wrong project");
        const failures = answer.recordingsNeedingAttention;
        recordings?.setTakesAttention(failures);
        attention.hidden = !!recordings || !failures;
        attention.textContent = attention.hidden ? "" : "⚠ Recordings need attention (" + failures + ")";
        const hasPickups = answer.edit.pickups.length > 0;
        const hasTakes = answer.edit.rows.some(row => row.takes.length);
        if (failures && !hasTakes && !hasPickups) { notice(message); return; }
        if (answer.recordings.length === 0 && !hasPickups) { notice("No presenter recordings yet."); return; }
        if (answer.edit.nothingRecorded && !hasTakes && !hasPickups) {
          notice("No takes found in the presenter recordings."); return;
        }
        result = answer;
        status.textContent = [message, answer.edit.readingsNotFound.length && "Some chosen readings are missing."].filter(Boolean).join(" ");
        if (!ctx.scriptRemountToken) refreshRows(keepFocus);
        if (hasDraftNotes() && !writing) scheduleNotes();
      } catch {
        if (!pending.signal.aborted) notice("Presenter takes couldn’t be loaded.");
      }
    }
    async function open() {
      const basis = openedAt = script();
      coverNotice?.remove();
      previousScroll = scroller().scrollTop;
      body().before(bar);
      syncPresenterTakesToolbar(frame);
      done.focus({ preventScroll: true });
      recordings?.openIfRunning();
      if (!basis.ready) { notice(STALE); return; }
      status.textContent = "Reading presenter takes…";
      await load(basis);
    }

    function refreshRecordings() {
      if (recordingsChanged && stillCurrent() && !writing && !refreshing) void reload("");
    }

    async function reload(message, catchUp = false, restoreFocus) {
      if (!openedAt || refreshing) return;
      const opening = openedAt;
      refreshing = true;
      content.setAttribute("aria-busy", "true");
      try {
        if (catchUp && !await ctx.edits?.refreshPresenterHead()) {
          if (openedAt === opening) notice(STALE);
          return;
        }
        if (openedAt !== opening) return;
        const basis = script();
        if (!basis.ready) { notice(STALE); return; }
        await load(basis, message, restoreFocus);
      } finally {
        refreshing = false;
        if (!writing) content.removeAttribute("aria-busy");
        refreshRecordings();
      }
    }

    async function saveChoice(basis, command, label, source, { receipt, afterSave } = {}) {
      if (writing || refreshing || !writable() || basis !== openedAt) {
        if (source) status.textContent = "The edit is updating. Try the choice again when it is ready.";
        return false;
      }
      if (!stillCurrent()) { void reload(UPDATED, true); return false; }
      writing = true;
      const startRow = selected;
      const cell = source?.closest("[data-takes-take]");
      const tick = source?.classList.contains("takes-tick") ? source.getAttribute("aria-label") : null;
      const restoreFocus = () => {
        if (selected !== startRow) return;
        const target = cell ? content.querySelector(`[data-takes-take="${cell.dataset.takesTake}"][data-takes-sentence="${cell.dataset.takesSentence}"] button`) :
          tick ? [...content.querySelectorAll(".takes-tick")].find(box => box.getAttribute("aria-label") === tick) : null;
        (target ?? (openCut && content.querySelector(".takes-cut-dock button")) ?? frame.querySelector("[data-takes-selected] .takes-row-button"))?.focus({ preventScroll: true });
      };
      content.setAttribute("aria-busy", "true");
      status.textContent = "Saving presenter choice…";
      try {
        const answer = await ctx.edits.presenterChoice(result.script, command, label, receipt);
        if (basis !== openedAt) return false;
        if (answer.stale || answer.ok) {
          let removed = false;
          if (answer.ok) {
            const repairing = command.changes.some(change => ["frame_reading", "cover_cut", "set_cut", "use_reading"].includes(change.kind));
            if (openCut && repairing) cutUndo = { tokenId: openCut.tokenId, undoEpoch: answer.undoToken };
            for (const change of command.changes) if (change.kind === "cover_cut") addedCovers.add(change.coverPayloadId);
            const current = script().document;
            removed = current && result.edit.cuts.some(cut => {
              const id = cut.cover?.toFill && cut.cover.payloadId;
              return id && !current.activeDraft.blocks.some(row => row.payload?.payloadId === id ||
                row.primaryVisualSequence?.slots.some(slot => slot.payload?.payloadId === id) ||
                row.unattachedVisuals?.some(item => item.payload.payloadId === id));
            });
            if (selected === startRow && command.changes.some(change =>
              change.rowId === startRow && ["use_reading", "clear_readings", "clear_reading"].includes(change.kind))) rowInHand = startRow;
            afterSave?.();
          }
          await reload(answer.stale ? UPDATED : removed ? "The unused cover card was removed." : "Presenter choice saved.",
            answer.stale || answer.arrived === false || !script().ready, label === "Edit pickup note" ? KEEP_GRID :
              receipt ? undefined : restoreFocus);
        } else {
          status.textContent = answer.message || "The reading change could not be saved.";
          if (source?.isConnected) source.focus({ preventScroll: true });
        }
        return answer.ok;
      } finally {
        writing = false;
        if (!refreshing) content.removeAttribute("aria-busy");
        followSavedHead();
        refreshRecordings();
      }
    }

    const wordsOf = line => ({ startTokenId: line.startTokenId, endTokenId: line.endTokenId });
    const editPickup = change => ({ kind: "edit_presenter_choices", changes: [change] });
    const focusNote = container => container.querySelector(".takes-pickup-note textarea")?.focus({ preventScroll: true });
    function openPickupNote(rowId, id) {
      if (!writable() || !stillCurrent()) return;
      const pickup = result?.edit.pickups.find(item => item.rowId === rowId && item.id === id);
      if (pickup) goToSentence({ ...pickup, sentence: pickup.sentences[0] }, null, focusNote);
    }
    async function afterNote(basis) {
      const note = pendingNote;
      if (await note.saved && basis === note.basis && openedAt?.revision === basis.revision + 1 && stillCurrent()) return openedAt;
      status.textContent = "The saved edit changed. Choose the reading or pickup again.";
    }
    async function togglePickup(rowId, sentence, takeId, source, { markOnly = false, pickupId } = {}) {
      if (pendingNote && !await afterNote(openedAt)) return;
      const entry = rowViews.get(rowId);
      const line = entry?.row.sentences.find(line => line.sentence === sentence);
      const pickup = pickupAt(rowId, sentence, pickupId);
      if (!line || !writable() || (pickupId && !pickup)) return;
      if (writing || refreshing) {
        status.textContent = "The edit is updating. Try the pickup again when it is ready.";
        return;
      }
      if (pickup && markOnly) {
        if (activeSentence?.sentence === sentence && content.querySelector(".takes-pickup-note textarea")) focusNote(content);
        else openPickupNote(rowId, pickup.id);
        return;
      }
      if (pickup && noteDrafts.has(pickup.id) && !await flushNotes()) return;
      const id = pickup?.id ?? view.crypto.randomUUID();
      const change = pickup ? { kind: "clear_pickup", rowId, id } :
        { kind: "set_pickup", rowId, id, words: wordsOf(line), note: "" };
      let saving;
      const receipt = pickup ? { message: "Pickup removed · row " + entry.number + ", sentence " + sentence } :
        { message: "Marked for pickup · row " + entry.number + ", sentence " + sentence,
          addNote: () => void saving.then(ok => { if (ok) openPickupNote(rowId, id); }) };
      saving = saveChoice(openedAt, editPickup(change), pickup ? "Remove pickup" : "Mark for pickup", source, {
        receipt,
        afterSave() {
          if (selected === rowId) passage = { rowId, pickupId: id, takeId, startTokenId: line.startTokenId };
        },
      });
      const saved = await saving;
      if (!saved || selected !== rowId || passage?.pickupId !== id) return;
      if (!pickup) {
        // The take menu and the dock open the same note, with focus ready for typing.
        focusNote(content);
      } else {
        (content.querySelector(".takes-pickup-toggle") ??
          content.querySelector(`.takes-num[data-takes-sentence="${sentence}"] button`))?.focus({ preventScroll: true });
      }
    }
    function scheduleNotes(delay = 450) {
      view.clearTimeout(noteTimer);
      noteTimer = view.setTimeout(() => void flushNotes(), delay);
    }
    function draftNote(pickup, text) {
      const draft = noteDrafts.get(pickup.id);
      noteDrafts.set(pickup.id, { ...pickup, text, note: draft?.conflicted ? pickup.note : draft?.note ?? pickup.note });
      scheduleNotes();
    }
    async function flushNotes() {
      view.clearTimeout(noteTimer);
      if (composingNote()) return false;
      if (writing || refreshing) {
        if (hasDraftNotes()) scheduleNotes();
        return false;
      }
      if (!result) { closing = false; return false; }
      for (const [id, draft] of noteDrafts) {
        if (draft.conflicted) continue;
        const pickup = result?.edit.pickups.find(item => item.id === id && item.rowId === draft.rowId);
        const row = openedAt?.document?.activeDraft.blocks.find(row => row.id === draft.rowId);
        const mark = row?.presenterPickups?.find(item => item.id === id);
        if (!pickup || !mark || pickup.note !== draft.note) {
          status.textContent = "The pickup changed elsewhere. Unsaved note: " + draft.text;
          draft.conflicted = true;
          closing = false;
          return false;
        }
        if (draft.text === pickup.note) { noteDrafts.delete(id); continue; }
        const sentences = rowViews.get(draft.rowId)?.row.sentences.filter(line => pickup.sentences.includes(line.sentence));
        const tokens = new Set(row.tokens.map(token => token.id));
        const words = tokens.has(mark.words.startTokenId) && tokens.has(mark.words.endTokenId) ? wordsOf(mark.words) :
          sentences?.length ? { startTokenId: sentences[0].startTokenId, endTokenId: sentences.at(-1).endTokenId } : null;
        if (!words) { closing = false; return false; }
        const basis = openedAt;
        const save = saveChoice(basis, editPickup({ kind: "set_pickup", rowId: draft.rowId, id, words, note: draft.text }),
          "Edit pickup note", null, {
            afterSave() {
              const latest = noteDrafts.get(id);
              if (latest) latest.note = draft.text;
            },
          });
        pendingNote = { basis, saved: save };
        const saved = await save;
        pendingNote = null;
        if (!saved) {
          if (result && openedAt !== basis && stillCurrent()) scheduleNotes();
          closing = false;
          return false;
        }
        if (noteDrafts.get(id)?.text === draft.text) noteDrafts.delete(id);
      }
      if (hasDraftNotes()) scheduleNotes();
      else if (closing) close();
      return true;
    }
    async function finish() {
      if (closing) return;
      if (!hasDraftNotes()) { close(); return; }
      closing = true;
      await flushNotes();
    }

    frame.addEventListener("click", event => {
      if (event.target.closest?.(BUTTON)) {
        if (openedAt) void finish(); else void open();
        return;
      }
      const prose = event.target.closest?.("[data-prose]");
      if (!result || !prose || !event.detail) return;
      const target = sentenceAtPoint(prose, event);
      if (!target) return;
      goToSentence(target);
      content.querySelector(`.takes-num[data-takes-sentence="${target.sentence}"] button`)?.focus({ preventScroll: true });
    }, { signal: listeners.signal });
    function sentenceAtPoint(prose, event) {
      const rowId = prose.getAttribute("data-prose");
      const entry = rowViews.get(rowId);
      const tokenId = entry && tokenAtPoint(prose, event.clientX, event.clientY);
      if (!tokenId) return;
      const row = openedAt.document?.activeDraft.blocks.find(row => row.id === rowId);
      const offsets = new Map(row?.tokens.map(token => [token.id, token]));
      const token = offsets.get(tokenId);
      if (!token) return;
      const line = entry.row.sentences.find(line => token.startOffset >= offsets.get(line.startTokenId)?.startOffset &&
        token.endOffset <= offsets.get(line.endTokenId)?.endOffset);
      if (line) return { rowId, sentence: line.sentence };
    }
    let hovered;
    frame.addEventListener("pointermove", event => {
      const prose = event.target.closest?.("[data-prose]");
      if (hovered && hovered !== prose) hovered.removeAttribute("title");
      hovered = result && prose;
      if (!hovered || !result.edit.pickups.some(item => item.rowId === prose.getAttribute("data-prose"))) return;
      const target = sentenceAtPoint(prose, event);
      const note = target && pickupAt(target.rowId, target.sentence)?.note;
      if (note && prose.title !== note) prose.title = note;
      else if (!note && prose.title) prose.removeAttribute("title");
    }, { signal: listeners.signal });
    frame.addEventListener("keydown", event => {
      if (!openedAt || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (player) player.close();
        else if (openCut) content.querySelector('[aria-label="Close the join"]')?.click();
        else void finish();
        return;
      }
      if (!result || !writable() || event.key.toLowerCase() !== "p" || event.repeat || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey ||
        event.target.isContentEditable || event.target.closest?.("input, textarea, select, [role=textbox]")) return;
      const focused = event.target.closest?.("[data-takes-sentence]");
      const sentence = focused ? Number(focused.dataset.takesSentence) : activeSentence?.sentence;
      if (!sentence) return;
      event.preventDefault();
      void togglePickup(selected, sentence, focused?.dataset.takesTake ?? activeSentence?.takeId, event.target, { markOnly: true });
    }, { signal: listeners.signal });
    function refreshRows(keepFocus) {
      if (!result) return;
      if (composingNote()) {
        deferredRefresh = () => refreshRows(keepFocus);
        return;
      }
      if (!stillCurrent()) {
        if (!editor()) notice(STALE);
        return;
      }
      const focus = document.activeElement;
      const gridSelection = keepFocus === KEEP_GRID ? selection?.snapshot() : null;
      const noteId = focus?.dataset.takesPickupNote;
      const noteSelection = noteId ? [focus.selectionStart, focus.selectionEnd, focus.selectionDirection] : null;
      const gridControl = keepFocus === KEEP_GRID && content.contains(focus) && focus.matches("button, input") ? focus : null;
      const focusCell = gridControl?.closest("[data-takes-take]");
      const restoreControl = container => {
        if (noteId) {
          const field = container.querySelector(`[data-takes-pickup-note="${CSS.escape(noteId)}"]`);
          field?.focus({ preventScroll: true });
          field?.setSelectionRange(...noteSelection);
        } else if (gridControl) {
          const target = focusCell ? content.querySelector(`[data-takes-take="${focusCell.dataset.takesTake}"][data-takes-sentence="${focusCell.dataset.takesSentence}"] button`) :
            [...container.querySelectorAll("button, input")].find(node =>
              node.getAttribute("aria-label") === gridControl.getAttribute("aria-label") &&
              node.textContent === gridControl.textContent && node.getClientRects().length > 0);
          target?.focus({ preventScroll: true });
        }
      };
      const focusedRow = [...controls].find(([, control]) => control === focus)?.[0];
      const at = content.querySelector(".takes-grid-scroll");
      const position = [at?.scrollLeft ?? 0, at?.scrollTop ?? 0];
      clearRows();
      showRows(noteId || gridControl ? restoreControl : null, gridSelection);
      const grid = content.querySelector(".takes-grid-scroll");
      if (grid) [grid.scrollLeft, grid.scrollTop] = position;
      if (focus === divider) divider.focus({ preventScroll: true });
      else if (focus === at) grid?.focus({ preventScroll: true });
      else if (focusedRow) controls.get(focusedRow)?.focus({ preventScroll: true });
      else if (gridControl && document.activeElement === document.body) restoreControl(content);
      if (typeof keepFocus === "function") keepFocus();
    }
    ctx.onResize(refreshRows);
    ctx.onRedrawSettled(() => {
      if (!openedAt) return;
      if (!button() || ctx.opensView("panel") || ctx.opensView("float") || ctx.opensView("sorting")) {
        close(false);
        return;
      }
      // A script redraw replaces the rows, but the view's status and Done keep their place.
      if (!writing && !refreshing) refreshRows();
    });
    function followSavedHead() {
      if (!result || writing || refreshing) return;
      if (!editor() && !stillCurrent()) { notice(STALE); return; }
      const current = script();
      if (!current.ready) return;
      if (!stillCurrent()) {
        void reload(current.undoEpoch !== openedAt.undoEpoch ? "" : UPDATED);
      } else if (frame.hasAttribute("data-takes-editable") !== !!writable()) refreshRows();
    }
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(followSavedHead));
    ctx.defer(() => { listeners.abort(); close(false); coverNotice?.remove(); });
  },
};
