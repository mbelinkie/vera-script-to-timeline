import { nameOfTake, takesElement } from "./presenter-takes-grid.js";

const CELL = "td[data-takes-take]";
const scopeName = sentences => sentences.length === 1 ? "sentence " + sentences[0] :
  "sentences " + sentences.reduce((runs, number) => {
    const last = runs.at(-1);
    if (last && last.at(-1) + 1 === number) last.push(number);
    else runs.push([number]);
    return runs;
  }, []).map(run => run.length === 1 ? run[0] : run[0] + "–" + run.at(-1)).join(", ");

function replacements(row, numbers, skipTake) {
  const names = row.takes.flatMap(take => {
    const used = numbers.filter(number => take.inUse.includes(number));
    return used.length && take.takeId !== skipTake ? [nameOfTake(take.number) + " (" + scopeName(used) + ")"] : [];
  });
  const saved = row.sentences.filter(line => numbers.includes(line.sentence) && line.choices.length &&
    !row.takes.some(take => take.inUse.includes(line.sentence))).map(line => line.sentence);
  if (saved.length) names.push("earlier choices (" + scopeName(saved) + ")");
  return names.join(" and ");
}

export function wireTakesSelection(panel, scroll, row, actions) {
  const document = panel.ownerDocument;
  const add = (tag, className, text) => takesElement(document, tag, className, text);
  const cells = [...scroll.querySelectorAll(CELL)];
  const takeById = new Map(row.takes.map(take => [take.takeId, take]));
  const wash = [...scroll.querySelectorAll("[data-takes-sentence]")];
  const menu = add("div", "takes-choice-menu");
  menu.setAttribute("role", "group");
  menu.hidden = true;
  panel.append(menu);

  let selected, auditioned, pointer, pending;
  let selectedLine;
  const numberOf = cell => Number(cell.dataset.takesSentence);
  const cellAt = (takeId, sentence) => cells.find(cell => cell.dataset.takesTake === takeId && numberOf(cell) === sentence);
  const boxAt = (takeId, sentence) => cellAt(takeId, sentence)?.querySelector("button");
  const cellFrom = node => node?.closest?.(CELL);
  const activeBox = () => selected && boxAt(selected.takeId, selected.edge);
  function placeMenu() {
    if (menu.hidden || !activeBox()) return;
    const box = activeBox().getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    const below = box.bottom - bounds.top + 6;
    const above = box.top - bounds.top - menu.offsetHeight - 6;
    menu.style.left = Math.max(8, Math.min(box.left - bounds.left, bounds.width - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(viewport.top - bounds.top, Math.min(
      below + menu.offsetHeight <= bounds.height ? below : above, bounds.height - menu.offsetHeight - 8,
    )) + "px";
  }
  scroll.addEventListener("scroll", placeMenu);

  function paint() {
    const shown = auditioned ?? selected;
    const from = shown && Math.min(shown.start, shown.edge);
    const to = shown && Math.max(shown.start, shown.edge);
    selectedLine?.removeAttribute("data-takes-line-picked");
    selectedLine = shown && boxAt(shown.takeId, shown.edge)?.closest("tr");
    selectedLine?.setAttribute("data-takes-line-picked", "");
    for (const cell of wash) {
      const start = numberOf(cell), end = start + cell.colSpan - 1;
      const first = Math.max(start, from), last = Math.min(end, to);
      if (shown && first <= last) {
        cell.style.setProperty("--takes-wash-from", (first - start) / cell.colSpan * 100 + "%");
        cell.style.setProperty("--takes-wash-to", (last - start + 1) / cell.colSpan * 100 + "%");
      } else {
        cell.style.removeProperty("--takes-wash-from");
        cell.style.removeProperty("--takes-wash-to");
      }
      const button = cell.querySelector("button.takes-box");
      if (!button) continue;
      const picked = Boolean(shown && cell.dataset.takesTake === shown.takeId && first <= last);
      button.setAttribute("aria-pressed", String(picked));
      cell.toggleAttribute("data-takes-picked", picked);
      cell.toggleAttribute("data-takes-trying", picked && Boolean(auditioned));
      cell.toggleAttribute("data-takes-first", picked && start === from);
      cell.toggleAttribute("data-takes-last", picked && start === to);
    }
    return actions.highlight(shown ? { from, to, takeId: shown.takeId } : null, Boolean(auditioned));
  }

  function select(cell, extend) {
    const takeId = cell.dataset.takesTake, target = numberOf(cell);
    if (extend && selected) {
      if (takeId !== selected.takeId) return false;
      let edge = selected.start;
      const step = Math.sign(target - edge);
      while (edge !== target && boxAt(takeId, edge + step)) edge += step;
      if (selected.edge === edge) return false;
      selected.edge = edge;
    } else {
      if (!boxAt(takeId, target)) return false;
      selected = { takeId, start: target, edge: target };
    }
    auditioned = null;
    pending?.abort();
    menu.hidden = true;
    paint();
    return true;
  }

  async function showMenu(restoreFocus) {
    if (!activeBox()) return;
    pending?.abort();
    const request = pending = new AbortController();
    const { takeId, start, edge } = selected;
    const from = Math.min(start, edge), to = Math.max(start, edge);
    const numbers = row.sentences.map(line => line.sentence).filter(number => from <= number && number <= to);
    const take = takeById.get(takeId);
    const title = scopeName(numbers) + " · " + nameOfTake(take.number);
    menu.setAttribute("aria-label", title);
    const loading = add("div", "takes-choice-note", "Checking the cuts…");
    loading.setAttribute("role", "status");
    menu.replaceChildren(loading);
    const pickup = numbers.length === 1 && take.inUse.includes(edge) && actions.pickupControls(edge, takeId);
    if (pickup) menu.append(pickup);
    menu.hidden = false;
    placeMenu();
    restoreFocus?.(menu);
    const options = await actions.options({ rowId: row.rowId, takeId, from, to }, request.signal);
    if (request.signal.aborted || !menu.isConnected) return;
    if (!options) {
      loading.textContent = "The cuts couldn’t be checked. Select the reading again.";
      return;
    }
    loading.remove();
    function offer(option, text, note, primary) {
      if (!option) return;
      const button = add("button", "takes-action" + (primary ? " primary" : ""), text);
      button.type = "button";
      button.disabled = !option.command;
      menu.insertBefore(button, pickup || null);
      if (note) menu.insertBefore(add("div", "takes-choice-note", note), pickup || null);
      if (option.reason) {
        button.setAttribute("aria-describedby", "takes-cut-reason-" + menu.childElementCount);
        const reason = add("div", "takes-choice-note", "This cut has no measured word time.");
        reason.id = button.getAttribute("aria-describedby");
        menu.insertBefore(reason, pickup || null);
      } else if (option.command) {
        button.addEventListener("click", () => void actions.save(option.command, text, activeBox()));
      }
    }
    const previous = replacements(row, numbers, takeId);
    offer(options.use, "Use " + scopeName(numbers), previous ? "Replaces " + previous : "", true);
    if (options.clear) {
      if (!options.use) menu.prepend(add("div", "takes-choice-note", title + " · chosen"));
      const removed = replacements(row, numbers);
      offer(options.clear, "Don’t use", removed ? "Removes " + removed : "", false);
    }
    const wholePrevious = replacements(row, take.reads, takeId);
    offer(options.whole, "Use whole take", (wholePrevious ? "Replaces " + wholePrevious : "Uses " + scopeName(take.reads)), false);
    if (options.use?.command || options.auditionCurrent) {
      const preview = add("button", "takes-action", "▶ Play in row");
      preview.type = "button";
      preview.setAttribute("aria-label", "Play in row");
      preview.addEventListener("click", () => actions.play({ kind: "reading", range: { from, to }, take, source: activeBox() }));
      menu.insertBefore(preview, pickup || null);
    }
    if (!menu.childElementCount) menu.append(add("div", "takes-choice-note", "This reading is unavailable."));
    placeMenu();
    if (document.activeElement === document.body) restoreFocus?.(menu);
  }

  scroll.addEventListener("pointerdown", event => {
    const cell = cellFrom(event.target);
    if (!cell || event.button !== 0 || !event.isPrimary || !event.target.matches("button.takes-box")) return;
    event.preventDefault();
    if (event.shiftKey && selected && selected.takeId !== cell.dataset.takesTake) return;
    select(cell, event.shiftKey);
    pointer = { id: event.pointerId, takeId: cell.dataset.takesTake };
    event.target.setPointerCapture(pointer.id);
    activeBox()?.focus({ preventScroll: true });
  });
  scroll.addEventListener("pointermove", event => {
    if (event.pointerId !== pointer?.id) return;
    const cell = cellFrom(document.elementFromPoint(event.clientX, event.clientY));
    if (cell?.dataset.takesTake === pointer.takeId && select(cell, true)) activeBox()?.focus({ preventScroll: true });
  });
  for (const kind of ["pointerup", "lostpointercapture"]) scroll.addEventListener(kind, event => {
    if (event.pointerId !== pointer?.id) return;
    pointer = null;
    void showMenu();
  });
  scroll.addEventListener("click", event => {
    const heading = event.target.closest(".takes-sentence-button, button.takes-gap");
    if (heading) {
      selectSentence(Number(heading.closest("[data-takes-sentence]").dataset.takesSentence));
      return;
    }
    const cell = cellFrom(event.target);
    if (!cell || !event.target.matches("button.takes-box") || event.detail > 0) return;
    select(cell, false);
    void showMenu();
  });
  panel.addEventListener("keydown", event => {
    if (!selected || menu.hidden) return;
    if (event.key === "Escape" && (menu.contains(event.target) || cellFrom(event.target))) {
      event.preventDefault();
      activeBox()?.focus({ preventScroll: true });
      pending?.abort();
      selected = null;
      menu.hidden = true;
      paint();
    } else if (event.key === "Tab" && !event.shiftKey && event.target === activeBox()) {
      const first = menu.querySelector("button:not(:disabled)");
      if (first) { event.preventDefault(); first.focus(); }
    }
  }, { signal: actions.signal });
  scroll.addEventListener("keydown", event => {
    const cell = cellFrom(event.target);
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!cell || !step || !event.target.matches("button.takes-box")) return;
    event.preventDefault();
    const takeId = cell.dataset.takesTake;
    if (!selected || selected.takeId !== takeId || selected.edge !== numberOf(cell)) select(cell, false);
    const next = cellAt(takeId, selected.edge + step);
    if (next) select(next, event.shiftKey);
    activeBox()?.focus();
    void showMenu();
  });
  function selectSentence(sentence, takeId, focus) {
    pending?.abort();
    menu.hidden = true;
    auditioned = null;
    selected = { takeId: boxAt(takeId, sentence) ? takeId : null, start: sentence, edge: sentence };
    paint();
    if (selected.takeId) {
      activeBox()?.scrollIntoView({ block: "nearest", inline: "nearest" });
      void showMenu(focus);
    } else {
      const heading = scroll.querySelector(`.takes-num[data-takes-sentence="${sentence}"]`);
      heading?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  return {
    dispose: () => pending?.abort(),
    selectSentence,
    clear() {
      pending?.abort();
      menu.hidden = true;
      selected = auditioned = null;
      paint();
    },
    snapshot: () => selected && { ...selected, menuOpen: !menu.hidden },
    audition(range) {
      if (range) {
        pending?.abort();
        menu.hidden = true;
      }
      auditioned = range ? { takeId: range.takeId, start: range.from, edge: range.to } : null;
      return paint();
    },
    restore(snapshot, focus) {
      selected = snapshot;
      paint();
      if (snapshot.menuOpen) void showMenu(focus);
    },
  };
}
