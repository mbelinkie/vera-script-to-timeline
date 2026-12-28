import { renderTakesGrid, takesElement } from "./presenter-takes-grid.js";

const BUTTON = "[data-takesbtn]";
const ROW = '[data-rowband][data-z20-row-kind="narration"]';
const DEFAULT_WIDTH = 404;
const MIN_WIDTH = 340;
const STALE = "The script has changed. Return to the script and reopen Presenter takes once it is saved.";

export default {
  id: "z81-presenter-takes",
  styleOrder: 181,
  styles: ["presenter-takes.css"],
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
    const controls = new Map();
    const inert = new Set();
    const script = () => {
      const state = ctx.edits?.state();
      return state ? { ...state, ready: state.settled === true && state.save === "saved" && !state.restoreLocked }
        : { ...saved.head, ready: true };
    };
    const stillCurrent = () => {
      const current = script();
      return current.ready && current.revision === openedAt.revision && current.digest === openedAt.digest;
    };
    function disable(node) {
      if (node && !node.inert) {
        node.inert = true;
        inert.add(node);
      }
    }
    function clearRows() {
      delete frame.dataset.takesRows;
      panel.remove();
      for (const [node, control] of controls) {
        delete node.dataset.takesSelected;
        control.parentElement.remove();
      }
      controls.clear();
      for (const node of inert) node.inert = false;
      inert.clear();
    }
    function setButton(active) {
      const opener = button();
      opener?.setAttribute("aria-pressed", String(active));
      if (active) opener?.setAttribute("aria-controls", bar.id);
      else opener?.removeAttribute("aria-controls");
    }
    function close(restoreFocus = true) {
      if (!openedAt) return;
      request?.abort();
      openedAt = result = selected = null;
      const hadRows = controls.size > 0;
      clearRows();
      bar.remove();
      frame.style.removeProperty("--takes-width");
      setButton(false);
      if (hadRows && scroller()) scroller().scrollTop = previousScroll;
      if (restoreFocus) button()?.focus({ preventScroll: true });
    }
    function notice(message) {
      const restore = controls.size && (panel.contains(document.activeElement) ||
        [...controls.values()].includes(document.activeElement));
      const hadRows = controls.size > 0;
      result = null;
      clearRows();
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

    function showRow(node, row, number) {
      selected = row.rowId;
      for (const [other, control] of controls) {
        const active = other === node;
        other.toggleAttribute("data-takes-selected", active);
        control.setAttribute("aria-pressed", String(active));
      }
      renderTakesGrid(content, result, row, number);
    }

    function showRows() {
      const rowsById = new Map(result.edit.rows.map(row => [row.rowId, row]));
      const rows = [...frame.querySelectorAll("[data-rowband]")];
      frame.dataset.takesRows = "";
      const visible = scroller().getBoundingClientRect();
      let first, inSight, picked;
      for (const [index, node] of rows.entries()) {
        const row = rowsById.get(node.getAttribute("data-rowband"));
        if (!row || !node.matches(ROW)) continue;
        const number = index + 1;
        const words = node.querySelector("[data-prose]")?.textContent?.trim();
        const audio = row.sentences.every(sentence => sentence.pictures.every(picture => picture.shows !== "on_camera"));
        const selector = add("button", "takes-row-button", "Row " + number + (row.mark === "ok" ? " ✓" : row.mark === "warning" ? " !" : ""));
        selector.type = "button";
        selector.setAttribute("aria-label", "Show takes for row " + number);
        if (words) selector.setAttribute("aria-description", words);
        const label = add("div", "takes-row-label");
        label.append(selector);
        if (audio) label.append(add("span", "takes-voice", "Voice-over"));
        node.querySelector("[data-leftcell]").prepend(label);
        controls.set(node, selector);
        selector.addEventListener("click", () => showRow(node, row, number));
        const choice = { node, row, number };
        if (row.rowId === selected) picked = choice;
        if (row.takes.length) {
          first ??= choice;
          const bounds = node.getBoundingClientRect();
          if (!inSight && bounds.bottom > visible.top && bounds.top < visible.bottom) inSight = choice;
        }
      }
      const initial = picked ?? inSight ?? first;
      if (!initial) { notice("No takes match this script."); return; }
      // Keep the live script, but prevent its authoring controls and the covered sidebar from receiving input.
      for (const node of frame.querySelectorAll(
        "#z20-script :is(button, a, input, select, textarea, [contenteditable], [tabindex]):not(.takes-row-button), " +
        "#next-side-panel, #next-footer, [data-stdiv], #next-z11-row2 button:not([data-takesbtn])",
      )) disable(node);
      body().append(panel);
      fit(!picked && initial.row.sentences.length >= 9 ? MIN_WIDTH : width);
      showRow(initial.node, initial.row, initial.number);
      if (!picked && !inSight) initial.node.scrollIntoView({ block: "nearest" });
    }

    async function open() {
      openedAt = script();
      previousScroll = scroller().scrollTop;
      body().before(bar);
      setButton(true);
      done.focus({ preventScroll: true });
      if (!openedAt.ready) { notice(STALE); return; }
      status.textContent = "Reading presenter takes…";
      const pending = request = new AbortController();
      try {
        const path = "/authoring/projects/" + saved.project.projectId +
          "/presenter-recordings/takes?expectedRevision=" + openedAt.revision;
        const response = await view.fetch(path, { headers: { ...saved.requestHeaders }, credentials: "same-origin",
          cache: "no-store", redirect: "error", signal: AbortSignal.any([pending.signal, AbortSignal.timeout(12_000)]) });
        if (pending.signal.aborted) return;
        if (response.status === 409) { notice(STALE); return; }
        if (!response.ok) throw new Error("Takes unavailable");
        const answer = await response.json();
        if (pending.signal.aborted) return;
        if (!stillCurrent() || answer.script?.revision !== openedAt.revision || answer.script?.digest !== openedAt.digest ||
            answer.script?.documentId !== openedAt.document.id) { notice(STALE); return; }
        if (answer.projectId !== saved.project.projectId) throw new Error("Wrong project");
        if (answer.recordings.length === 0) { notice("No presenter recordings yet."); return; }
        if (answer.edit.nothingRecorded && !answer.edit.rows.some(row => row.takes.length)) {
          notice("No takes found in the presenter recordings."); return;
        }
        result = answer;
        status.textContent = answer.edit.readingsNotFound.length ? "Some chosen readings are missing." : "";
        showRows();
      } catch {
        if (!pending.signal.aborted) notice("Presenter takes couldn’t be loaded.");
      }
    }

    const listeners = new AbortController();
    frame.addEventListener("click", event => {
      if (!event.target.closest?.(BUTTON)) return;
      if (openedAt) close(); else void open();
    }, { signal: listeners.signal });
    frame.addEventListener("keydown", event => {
      if (!openedAt || event.defaultPrevented || event.key !== "Escape") return;
      event.preventDefault();
      close();
    }, { signal: listeners.signal });
    ctx.onResize(() => {
      if (!openedAt) return;
      setButton(true);
      if (!result) return;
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
    });
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(() => {
      if (result && !stillCurrent()) notice(STALE);
    }));
    ctx.defer(() => { listeners.abort(); close(false); });
  },
};
