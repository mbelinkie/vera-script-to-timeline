import { renderTakesGrid, takesElement } from "./presenter-takes-grid.js";
import { wordElement } from "./narration-region.js";
import { syncPresenterTakesToolbar } from "./z11-row2.js";
import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { createPresenterRowPlayer } from "./presenter-row-player.js";
import { mountRecordings } from "./z82-recordings.js";

const BUTTON = "[data-takesbtn]";
const ROW = '[data-rowband][data-z20-row-kind="narration"]';
const DEFAULT_WIDTH = 404;
const MIN_WIDTH = 340;
const STALE = "The script has changed. Return to the script and reopen Presenter takes once it is saved.";
const UPDATED = "The script changed elsewhere. Presenter takes are up to date.";
const HIGHLIGHT = "presenter-takes-selection";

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
    const done = add("button", "takes-done", "Done");
    done.type = "button";
    const playAll = add("button", "takes-play-all", "▶ Play all");
    playAll.type = "button";
    playAll.hidden = true;
    bar.append(add("strong", "", "Presenter takes"), status, done);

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
    let rowLifetime, endSelection, player, passage, writing = false, refreshing = false;
    let all, playRows = [], selection, paintPosition, pausedTag;
    let recordingsChanged = false;
    const recordings = mountRecordings(ctx, { bar, body, done, back: () => close(),
      reloadTakes: () => { recordingsChanged = true; refreshRecordings(); }, refreshRows,
      showImports: showing => { playAll.hidden = showing || !playRows.length; if (showing) all?.player.close(false); } });
    done.before(playAll);
    const controls = new Map();
    const inert = new Set();
    const restoreProse = [];
    const framingLabels = [];
    const framingSplits = [];
    const selectionSplits = [];
    const pausedSplits = [];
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
    function removePausedTag() {
      pausedTag?.remove();
      pausedTag = null;
      for (const undo of pausedSplits.splice(0).reverse()) undo();
    }
    function highlight(node, row, range) {
      removePausedTag();
      view.CSS.highlights?.delete(HIGHLIGHT);
      for (const undo of selectionSplits.splice(0).reverse()) undo();
      passage = null;
      const prose = node?.querySelector("[data-prose]");
      if (!range || !prose || !view.Highlight) return;
      const first = wordElement(prose, row.sentences[range.from - 1].startTokenId, selectionSplits);
      const last = wordElement(prose, row.sentences[range.to - 1].endTokenId, selectionSplits);
      if (!first || !last) return;
      passage = document.createRange();
      passage.setStartBefore(first);
      passage.setEndAfter(last);
      view.CSS.highlights.set(HIGHLIGHT, new view.Highlight(passage));
    }
    function revealPassage() {
      if (!passage) return;
      const scroll = scroller(), floating = body().querySelector(".takes-player");
      if (!scroll || !floating) return;
      const words = passage.getBoundingClientRect();
      const top = scroll.getBoundingClientRect().top + 12;
      const bottom = floating.getBoundingClientRect().top - 12;
      if (words.top < top) scroll.scrollTop += words.top - top;
      else if (words.bottom > bottom) scroll.scrollTop += Math.min(words.top - top, words.bottom - bottom);
    }
    function clearSelection() {
      player?.close(false);
      rowLifetime?.abort();
      endSelection?.dispose();
      endSelection = null;
      selection = paintPosition = null;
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
      recordings?.clearRows();
      delete frame.dataset.takesRows;
      delete frame.dataset.takesEditable;
      panel.remove();
      for (const [node, control] of controls) {
        delete node.dataset.takesSelected;
        control.parentElement.remove();
      }
      controls.clear();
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
      all?.player.close(false);
      openedAt = result = selected = null;
      recordingsChanged = false;
      const hadRows = controls.size > 0;
      bar.remove();
      clearRows();
      playRows = [];
      paintPlayAll();
      recordings?.close();
      frame.style.removeProperty("--takes-width");
      if (hadRows && scroller()) scroller().scrollTop = previousScroll;
      if (restoreFocus) button()?.focus({ preventScroll: true });
    }
    function notice(message) {
      const restore = controls.size && (panel.contains(document.activeElement) ||
        [...controls.values()].includes(document.activeElement));
      const hadRows = controls.size > 0;
      all?.player.close(false);
      result = null;
      clearRows();
      playRows = [];
      paintPlayAll();
      recordings?.resetRows();
      if (hadRows && scroller()) scroller().scrollTop = previousScroll;
      status.textContent = message;
      if (restore) done.focus({ preventScroll: true });
    }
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
    done.addEventListener("click", () => close());

    function paintPlayAll() {
      const start = playRows.find(({ row }) => row.rowId === selected);
      playAll.hidden = !playRows.length || done.textContent !== "Done";
      playAll.textContent = all ? "■ Stop all" : "▶ Play all";
      const from = start ? "row " + start.number + (selection ? ", sentence " + selection.from : "") : "the start";
      const label = all ? "Stop Play all" : "Play all from " + from + " to the end of the " +
        (playRows.length < result?.edit.rows.length ? "filtered rows" : "script");
      playAll.setAttribute("aria-label", label);
      playAll.setAttribute("aria-pressed", String(Boolean(all)));
      playAll.title = label;
    }
    function paintAllMoment(moment, fraction, force = false) {
      if (!all || selected !== all.rowId || !paintPosition) return;
      paintPosition(moment, fraction, null, null, all.player.position().play, force);
    }
    function paintHold(held) {
      removePausedTag();
      const current = all && playRows.find(({ row }) => row.rowId === all.rowId);
      if (!current) return;
      const { node, row } = current;
      node.toggleAttribute("data-takes-held", held);
      const moment = all.player.currentMoment();
      if (held && moment) {
        pausedTag = add("span", "takes-paused-tag", "❚❚ Paused here");
        const token = row.sentences[moment.sentence - 1]?.startTokenId;
        const prose = node.querySelector("[data-prose]");
        const anchor = token && prose && wordElement(prose, token, pausedSplits);
        if (anchor) anchor.before(pausedTag);
        else node.querySelector(".takes-row-label")?.append(pausedTag);
      }
      if (!held) {
        endSelection?.audition(null);
        paintAllMoment(moment, all.fraction, true);
      }
    }
    function playCurrent({ row, number, node }, position = {}) {
      all.rowId = row.rowId;
      all.result = result;
      if (selected !== row.rowId) showRow(node, row, number);
      all.player.showSequence(playRows, row.rowId, all.startLabel);
      const basis = openedAt;
      async function answers(scope, signal) {
        const response = await read(basis, scope, signal);
        if (response.status === 409) {
          // Keep the requested place while the saved-head subscription catches up.
          await reload(UPDATED, true);
          return;
        }
        if (!response.ok || signal.aborted) return;
        const answer = await response.json();
        if (matches(basis, answer.script) && !signal.aborted) return answer;
      }
      void all.player.start({ kind: "current", row, number, result, answers, ...position });
      paintHold(position.play === false);
    }
    function moveAll(direction, ended) {
      if (!all) return;
      if (ended && !all.player.position().play) return;
      if (ended && (refreshing || !stillCurrent())) {
        all.atEnd = true;
        return;
      }
      const index = playRows.findIndex(({ row }) => row.rowId === all.rowId);
      const next = playRows[index + direction];
      if (index < 0 || !next) {
        if (ended) all.player.close();
        return;
      }
      all.atEnd = false;
      playCurrent(next, { play: all.player.position().play });
    }
    function updateAll(previous) {
      if (!all) return;
      if (!all.player.root.isConnected) body().append(all.player.root);
      const current = playRows.find(({ row }) => row.rowId === all.rowId);
      if (current) {
        all.player.showSequence(playRows, all.rowId, all.startLabel);
        if (all.atEnd && stillCurrent()) {
          if (!refreshing) moveAll(1, true);
        }
        else if (all.result !== result) {
          const position = all.player.position();
          all.atEnd = false;
          playCurrent(current, position);
        } else {
          paintAllMoment(all.player.currentMoment(), all.fraction, true);
          paintHold(!all.player.position().play);
        }
        return;
      }
      const oldIndex = previous.findIndex(({ row }) => row.rowId === all.rowId);
      const remaining = new Set(previous.slice(oldIndex + 1).map(({ row }) => row.rowId));
      const next = playRows.find(({ row }) => remaining.has(row.rowId));
      if (next) playCurrent(next, { play: all.player.position().play });
      else all.player.close();
    }
    playAll.addEventListener("click", () => {
      if (all) { all.player.close(); return; }
      const start = playRows.find(({ row }) => row.rowId === selected) ?? playRows[0];
      if (!start || !stillCurrent()) return;
      const sentence = selection?.from;
      player?.close(false);
      endSelection?.audition(null);
      const sequencePlayer = createPresenterRowPlayer({
        host: body(), path: path.replace(/\/takes$/u, ""), headers: saved.requestHeaders,
        sequence: { move: moveAll, onHold: paintHold },
        onPosition(moment, fraction) {
          all.fraction = fraction;
          paintAllMoment(moment, fraction);
          if (!pausedTag && !all.player.position().play) paintHold(true);
        },
        onClose(source) {
          all = null;
          removePausedTag();
          frame.querySelector("[data-takes-held]")?.removeAttribute("data-takes-held");
          paintPosition?.(null);
          highlight();
          paintPlayAll();
          if (source) playAll.focus({ preventScroll: true });
        },
      });
      all = { player: sequencePlayer, startLabel: "from row " + start.number, fraction: 0 };
      playCurrent(start, { sentence });
      paintPlayAll();
      sequencePlayer.focus();
    });

    function showRow(node, row, number) {
      clearSelection();
      frame.querySelector("[data-takes-held]")?.removeAttribute("data-takes-held");
      selected = row.rowId;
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
          if (answer.takes && result && answer.takes.catalogueRevision !== result.catalogueRevision) {
            const fresh = answer.takes.edit.rows.find(item => item.rowId === row.rowId);
            if (fresh) {
              result = answer.takes;
              renderGrid(fresh);
            }
          }
          return answer;
        } catch { /* The menu explains when the cuts couldn't be checked. */ }
      }
      const save = (command, label, focus) => saveChoice(basis, command, label, focus);
      let playRow, lastSentence, lastTake, ring, head;
      const playLabel = "Play row " + number;
      function position(moment, fraction, range, take, follow = true, force = false) {
        if (!moment && range) {
          endSelection?.audition({ ...range, takeId: take.takeId });
          revealPassage();
        }
        if (force || moment?.sentence !== lastSentence || moment?.takeId !== lastTake || !moment) {
          ring?.removeAttribute("data-takes-playing");
          head?.style.removeProperty("--takes-playhead");
          head = ring = null;
          lastSentence = moment?.sentence;
          lastTake = moment?.takeId;
          if (moment && !range && follow) {
            highlight(node, row, { from: lastSentence, to: lastSentence });
            revealPassage();
          }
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
      paintPosition = position;
      function play(change) {
        all?.player.close(false);
        if (change.kind === "current" && playRow.hasAttribute("data-stopping")) { player?.close(); return; }
        if (!player) {
          player = createPresenterRowPlayer({ host: body(), path: path.replace(/\/takes$/u, ""),
            headers: saved.requestHeaders, save, onPosition: position,
            onClose(source) {
              player = null;
              position(null);
              endSelection?.audition(null);
              highlight();
              playRow.removeAttribute("data-stopping");
              playRow.textContent = "▶ " + playLabel;
              playRow.setAttribute("aria-label", playLabel);
              const replacement = source?.getAttribute("aria-label") === "Play suggestion" &&
                content.querySelector('[aria-label="Play suggestion"]');
              (source?.isConnected ? source : replacement || (source ? playRow : null))?.focus({ preventScroll: true });
            },
          });
        }
        if (!change.range) { endSelection?.audition(null); highlight(); }
        playRow.toggleAttribute("data-stopping", change.kind === "current");
        playRow.textContent = change.kind === "current" ? "■ Stop" : "▶ " + playLabel;
        playRow.setAttribute("aria-label", change.kind === "current" ? "Stop row " + number : playLabel);
        node.scrollIntoView({ block: "start", inline: "nearest" });
        void player.start({ ...change, row, number, result, answers });
        player.focus();
      }
      let gridLifetime;
      function renderGrid(line) {
        gridLifetime?.abort();
        endSelection?.dispose();
        gridLifetime = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, gridLifetime.signal]);
        const previous = content.querySelector(".takes-grid-scroll");
        const position = previous && [previous.scrollLeft, previous.scrollTop];
        const grid = renderTakesGrid(content, result, line, number, {
          signal, highlight(range) {
            if (range) all?.player.hold();
            selection = range;
            highlight(node, line, range);
            if (all && !all.player.position().play) paintHold(true);
            paintPlayAll();
          },
          options: async (scope, pending = signal) => (await answers(scope, pending))?.options,
          save: writable() ? save : null, play,
        });
        playRow = grid.playRow;
        endSelection = grid.selection;
        if (position) content.querySelector(".takes-grid-scroll").scrollTo(...position);
      }
      renderGrid(row);
      paintPlayAll();
    }

    function showFraming(prose, row) {
      let previous = null;
      for (const { pictures } of row.sentences) {
        for (const picture of pictures) {
          const framing = picture.shows === "on_camera" ? picture.framing : null;
          if (framing && framing !== previous) {
            const word = wordElement(prose, picture.startTokenId, framingSplits);
            if (word) {
              const label = add("span", "takes-framing", framing === "tight" ? "Tight" : "Wide");
              word.before(label);
              framingLabels.push(label);
            }
          }
          previous = framing;
        }
      }
    }

    function showRows() {
      const rowsById = new Map(result.edit.rows.map(row => [row.rowId, row]));
      const rows = [...frame.querySelectorAll("[data-rowband]")];
      const matching = recordings?.filterRows(result, rows);
      const previous = playRows;
      playRows = [];
      frame.dataset.takesRows = "";
      frame.toggleAttribute("data-takes-editable", !!writable());
      const visible = scroller().getBoundingClientRect();
      let first, inSight, picked;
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
        const choice = { node, row, number };
        selector.addEventListener("click", () => {
          if (!all) showRow(node, result.edit.rows.find(item => item.rowId === row.rowId) ?? row, number);
        });
        if (row.sentences.length) playRows.push(choice);
        if (row.rowId === (all?.rowId ?? selected)) picked = choice;
        if (row.takes.length) {
          first ??= choice;
          const bounds = node.getBoundingClientRect();
          if (!inSight && bounds.bottom > visible.top && bounds.top < visible.bottom) inSight = choice;
        }
      }
      const initial = picked ?? inSight ?? first ?? playRows[0];
      if (!initial) { notice("No takes match this script."); return; }
      // Keep the live script, but prevent its authoring controls and the covered sidebar from receiving input.
      for (const node of frame.querySelectorAll(
        "#z20-script :is(button, a, input, select, textarea, [contenteditable], [tabindex]):not(.takes-row-button, [data-prose]), " +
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
      showRow(initial.node, initial.row, initial.number);
      updateAll(previous);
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
        if (answer.recordings.length === 0) { notice("No presenter recordings yet."); return; }
        if (!all && answer.edit.nothingRecorded && !answer.edit.rows.some(row => row.takes.length)) {
          notice("No takes found in the presenter recordings."); return;
        }
        result = answer;
        status.textContent = [message, answer.edit.readingsNotFound.length && "Some chosen readings are missing."].filter(Boolean).join(" ");
        if (!ctx.scriptRemountToken) refreshRows(keepFocus);
      } catch {
        if (!pending.signal.aborted) notice("Presenter takes couldn’t be loaded.");
      }
    }
    async function open() {
      const basis = openedAt = script();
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
        if (all?.atEnd && stillCurrent()) moveAll(1, true);
        refreshRecordings();
      }
    }

    async function saveChoice(basis, command, label, source) {
      if (writing || refreshing || !writable() || basis !== openedAt) return;
      if (!stillCurrent()) { void reload(UPDATED, true); return; }
      writing = true;
      const startRow = selected;
      const cell = source?.closest("[data-takes-take]");
      const tick = source?.classList.contains("takes-tick") ? source.getAttribute("aria-label") : null;
      const restoreFocus = () => {
        if (selected !== startRow) return;
        const target = cell ? content.querySelector(`[data-takes-take="${cell.dataset.takesTake}"][data-takes-sentence="${cell.dataset.takesSentence}"] button`) :
          tick ? [...content.querySelectorAll(".takes-tick")].find(box => box.getAttribute("aria-label") === tick) : null;
        (target ?? frame.querySelector("[data-takes-selected] .takes-row-button"))?.focus({ preventScroll: true });
      };
      content.setAttribute("aria-busy", "true");
      status.textContent = "Saving presenter choice…";
      try {
        const answer = await ctx.edits.presenterChoice(result.script, command, label);
        if (basis !== openedAt) return;
        if (answer.stale || answer.ok) {
          await reload(answer.stale ? UPDATED : "Presenter choice saved.",
            answer.stale || answer.arrived === false || !script().ready, restoreFocus);
        } else {
          status.textContent = answer.message || "The reading change could not be saved.";
          if (source?.isConnected) source.focus({ preventScroll: true });
        }
      } finally {
        writing = false;
        if (!refreshing) content.removeAttribute("aria-busy");
        followSavedHead();
        refreshRecordings();
      }
    }

    const listeners = new AbortController();
    frame.addEventListener("click", event => {
      if (all && (panel.contains(event.target) || event.target.closest?.("#z20-script"))) all.player.hold();
    }, { capture: true, signal: listeners.signal });
    frame.addEventListener("keydown", event => {
      if (event.key !== " " || !all || all.player.position().play) return;
      if (!event.target.closest?.(".takes-box, #z20-script [data-prose], #z20-script .takes-row-button")) return;
      event.preventDefault();
      all.player.toggle();
    }, { capture: true, signal: listeners.signal });
    frame.addEventListener("click", event => {
      if (!event.target.closest?.(BUTTON)) return;
      if (openedAt) close(); else void open();
    }, { signal: listeners.signal });
    frame.addEventListener("keydown", event => {
      if (!openedAt || event.defaultPrevented) return;
      if (all && event.key === " " && !event.target.closest?.("button, input, textarea, select, [contenteditable=true]")) {
        event.preventDefault();
        all.player.toggle();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (all) all.player.close(); else if (player) player.close(); else close();
    }, { signal: listeners.signal });
    function refreshRows(keepFocus) {
      if (!result) return;
      if (!stillCurrent()) {
        if (!editor() && !all) notice(STALE);
        return;
      }
      const focus = document.activeElement;
      const focusedRow = [...controls].find(([, control]) => control === focus)?.[0];
      const at = content.querySelector(".takes-grid-scroll");
      const position = [at?.scrollLeft ?? 0, at?.scrollTop ?? 0];
      clearRows();
      showRows();
      const grid = content.querySelector(".takes-grid-scroll");
      if (grid) [grid.scrollLeft, grid.scrollTop] = position;
      if (focus === divider) divider.focus({ preventScroll: true });
      else if (focus === at) grid?.focus({ preventScroll: true });
      else if (focusedRow) controls.get(focusedRow)?.focus({ preventScroll: true });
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
      if (!writing && !refreshing) {
        if (all && !stillCurrent()) followSavedHead();
        else refreshRows();
      }
    });
    function followSavedHead() {
      if (!result || writing || refreshing) return;
      if (!editor() && !all && !stillCurrent()) { notice(STALE); return; }
      const current = script();
      if (!current.ready) return;
      if (!stillCurrent()) {
        void reload(current.undoEpoch !== openedAt.undoEpoch ? "" : UPDATED);
      } else if (frame.hasAttribute("data-takes-editable") !== !!writable()) refreshRows();
    }
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(followSavedHead));
    ctx.defer(() => { listeners.abort(); close(false); });
  },
};
