// TL#1929: the Recording list in the side panel, matching S03 Recording Status r6.3, F1 to F5.
import { cssZoom } from "./css-zoom.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import {
  bySection, chosenOption, entryKey, entryNote, FILTERS, filterEntries, filtering, KINDS, offeredOptions,
  pictureName, plural, quoteParts, recordedLabel,
} from "./z75-recording-model.js";

const FONT = "400 12.5px Inter";
/** The width a quote wraps in, one pixel short so rounding never makes a third line. */
const QUOTE_INSET = 21;

function measurer(document) {
  const canvas = document.createElement("canvas").getContext("2d");
  let widths = new Map();
  return {
    of(text) {
      canvas.font = FONT;
      if (!widths.has(text)) widths.set(text, canvas.measureText(text).width);
      return widths.get(text);
    },
    forget() { widths = new Map(); },
  };
}

/**
 * `view` is the reader's own: which filters are on, the selected entry, and the
 * entry the list's one tab stop is on. It outlives the elements, which are
 * drawn again on every change.
 */
export function createRecordingList(document, { read, view, retry, select }) {
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const root = el("section", "z75-recording");
  root.setAttribute("data-z75-recording", "");
  root.setAttribute("aria-label", "Passages to record");
  const filters = el("div", "z75-filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "Filter passages");
  const bar = el("div", "z75-bar");
  const count = el("span", "z75-count");
  const order = el("span", "z75-order", "Script order");
  const clear = el("button", "z75-clear", "Clear");
  clear.type = "button";
  clear.setAttribute("aria-label", "Clear filters");
  bar.append(count, order, clear);
  // Said once for each change, apart from the visible count, which is redrawn with the list.
  const said = el("div", "z75-said");
  said.setAttribute("role", "status");
  const note = el("p", "z75-intro");
  const list = el("div", "z75-list");
  list.setAttribute("data-z75-list", "");
  root.append(filters, bar, said, note, list);
  const measure = measurer(document);
  let menu = null;
  // An entry of one read never changes, so its words are fitted once for each width.
  let fitted = new WeakMap(), fittedWidth = 0;
  function partsOf(entry, width) {
    if (width !== fittedWidth) { fitted = new WeakMap(); fittedWidth = width; }
    if (!fitted.has(entry)) fitted.set(entry, quoteParts(entry, width, measure.of));
    return fitted.get(entry);
  }

  const buttons = FILTERS.map(filter => {
    const holder = el("div", "z75-filter");
    const button = el("button");
    button.type = "button";
    button.setAttribute("data-z75-filter", filter.key);
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.append(el("span"), el("span", "z75-caret"));
    button.addEventListener("click", () => menu?.button === button ? closeMenu(true) : openMenu(filter, button, holder));
    button.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      openMenu(filter, button, holder, event.key === "ArrowUp");
    });
    holder.append(button);
    filters.append(holder);
    return { filter, button };
  });

  function closeMenu(restore) {
    releaseOverlay(document, closeMenu);
    if (!menu) return;
    const { element, button } = menu;
    menu = null;
    element.remove();
    button.setAttribute("aria-expanded", "false");
    if (restore) button.focus({ preventScroll: true });
  }
  function openMenu(filter, button, holder, fromEnd = false) {
    claimOverlay(document, closeMenu);
    const element = el("div", "z75-menu");
    element.setAttribute("role", "menu");
    element.setAttribute("aria-label", filter.name);
    const chosen = chosenOption(filter, view.filters);
    for (const { value, label } of [{ value: null, label: filter.any }, ...offeredOptions(filter, view.filters, read.status?.entries ?? [])]) {
      const item = el("button", "", label);
      item.type = "button";
      item.tabIndex = -1;
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String((chosen?.value ?? null) === value));
      item.setAttribute("data-z75-option", value ?? "any");
      item.addEventListener("click", () => {
        if (value === null) delete view.filters[filter.key];
        else view.filters[filter.key] = value;
        closeMenu(false);
        render({ filtered: true });
        button.focus({ preventScroll: true });
      });
      element.append(item);
    }
    const items = [...element.children];
    element.addEventListener("keydown", event => {
      const at = items.indexOf(document.activeElement);
      const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
      if (to !== undefined) items[to].focus();
      else if (event.key === "Escape") closeMenu(true);
      else if (event.key === "Tab") { closeMenu(true); return; }
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    holder.append(element);
    // The panel cuts off what does not fit in it, so a menu near its right edge moves left.
    const box = element.getBoundingClientRect(), over = box.right - filters.getBoundingClientRect().right;
    if (over > 0) element.style.left = -over / cssZoom(element, box) + "px";
    menu = { element, button };
    button.setAttribute("aria-expanded", "true");
    (fromEnd ? items.at(-1) : items.find(item => item.getAttribute("aria-checked") === "true")).focus({ preventScroll: true });
  }
  const outside = event => { if (menu && !menu.element.contains(event.target) && !menu.button.contains(event.target)) closeMenu(false); };
  document.addEventListener("pointerdown", outside, true);

  clear.addEventListener("click", () => {
    view.filters = {};
    render({ filtered: true });
    // The button is gone with the filters.
    buttons[0].button.focus({ preventScroll: true });
  });

  list.addEventListener("scroll", () => { view.top = list.scrollTop; });
  // Moving the list blurs it, and it is drawn again before anything else can happen.
  let blurred = false;
  list.addEventListener("focusout", event => {
    if (event.relatedTarget) return;
    blurred = true;
    setTimeout(() => { blurred = false; });
  });
  const entryNodes = () => [...list.querySelectorAll("[data-z75-entry]")];
  function rove(node) {
    for (const other of list.querySelectorAll('[data-z75-entry][tabindex="0"]')) other.tabIndex = -1;
    node.tabIndex = 0;
    view.place = node.getAttribute("data-z75-entry");
  }
  list.addEventListener("focusin", event => {
    const node = event.target.closest?.("[data-z75-entry]");
    if (node) rove(node);
  });
  list.addEventListener("keydown", event => {
    const nodes = entryNodes(), at = nodes.indexOf(document.activeElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: nodes.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    nodes[Math.min(Math.max(to, 0), nodes.length - 1)].focus();
  });
  list.addEventListener("click", event => {
    const node = event.target.closest?.("[data-z75-entry]");
    const entry = node && read.status?.entries.find(item => entryKey(item) === node.getAttribute("data-z75-entry"));
    if (!entry) return;
    view.selected = entryKey(entry);
    for (const other of list.querySelectorAll('[aria-current="true"]')) other.removeAttribute("aria-current");
    node.setAttribute("aria-current", "true");
    select(entry);
  });

  function entryNode(entry, width) {
    const node = el("button", "z75-entry");
    node.type = "button";
    node.tabIndex = -1;
    node.setAttribute("data-z75-entry", entryKey(entry));
    node.setAttribute("data-z75-kind", entry.kind);
    if (view.selected === entryKey(entry)) node.setAttribute("aria-current", "true");
    const head = el("span", "z75-head");
    head.append(el("span", "z75-kind", KINDS[entry.kind]), el("span", "z75-picture", "· " + pictureName(entry)));
    const quote = el("span", "z75-quote");
    quote.append("“");
    for (const [text, changed] of partsOf(entry, width)) quote.append(changed ? el("mark", "", text) : text);
    quote.append("”");
    node.append(head, quote);
    if (entry.kind === "pickup") {
      const shot = read.status.sentences.find(line => line.startTokenId === entry.startTokenId);
      if (shot?.state === "recorded") node.append(el("span", "z75-note", recordedLabel(shot.shotOn)));
    } else node.append(el("span", "z75-note", entryNote(entry, read.status.lastShotOn)));
    // A missing or rewritten recording can carry pickup notes of its own.
    if (entry.kind !== "video_missing") {
      for (const { note } of entry.pickups) {
        if (!note.trim()) continue;
        const detail = el("span", "z75-note");
        detail.append(el("strong", "", "Note:"), " " + note.trim());
        detail.title = note;
        node.append(detail);
      }
    }
    return node;
  }

  /**
   * `filtered`: the reader changed a filter, so the list starts at its top again and its new count
   * is said. `moved`: the page put the list elsewhere, which took its scroll position and focus.
   */
  function render({ filtered = false, moved = false } = {}) {
    // Read before anything changes: each look at the page after a change lays it out again.
    const width = list.clientWidth - QUOTE_INSET, top = filtered ? 0 : moved ? view.top ?? 0 : list.scrollTop,
      hadFocus = list.contains(document.activeElement) || moved && blurred;
    const { status } = read;
    const all = status?.entries ?? [], entries = filterEntries(all, view.filters), on = filtering(view.filters);
    const empty = all.length === 0;
    // With nothing in the list there is nothing to filter, unless a filter is still on.
    filters.hidden = bar.hidden = empty;
    if (empty) closeMenu(false);
    for (const { filter, button } of buttons) {
      const chosen = chosenOption(filter, view.filters);
      button.firstChild.textContent = chosen?.label ?? filter.name;
      button.toggleAttribute("data-z75-on", Boolean(chosen));
      if (chosen) button.setAttribute("aria-label", filter.name + ": " + chosen.label);
      else button.removeAttribute("aria-label");
    }
    bar.toggleAttribute("data-z75-on", on);
    count.textContent = on ? entries.length + " of " + all.length : plural(all.length, "passage");
    order.hidden = on;
    clear.hidden = !on;
    const intro = status?.nothingRecorded && !empty && !on;
    note.hidden = !intro;
    note.textContent = intro ? "No recordings yet. These are the passages to record." : "";
    if (filtered) said.textContent = on ? `${entries.length} of ${plural(all.length, "passage")}` : plural(all.length, "passage");

    const nodes = [];
    if (!status) {
      const message = el("p", "z75-message", read.failed ? "Couldn’t load what still needs recording." : "Loading…");
      nodes.push(message);
      if (read.failed) {
        const again = el("button", "z75-retry", "Try again");
        again.type = "button";
        again.addEventListener("click", retry);
        nodes.push(again);
      }
    } else if (empty) {
      // A script with no words yet has nothing recorded either.
      nodes.push(el("p", "z75-message", status.sentences.length ? "Everything is recorded" : "Nothing to record yet"));
    } else if (!entries.length) nodes.push(el("p", "z75-message", "No passages match these filters"));
    else {
      for (const [index, { title, entries: held }] of bySection(status, entries).entries()) {
        const group = el("section", "z75-section"), heading = el("h3", "z75-title");
        heading.id = "z75-section-" + index;
        const held_ = el("span", "", String(held.length));
        held_.setAttribute("aria-hidden", "true");
        const name = el("span", "", title);
        heading.setAttribute("aria-label", title + ", " + plural(held.length, "passage"));
        heading.append(name, held_);
        group.setAttribute("aria-labelledby", heading.id);
        group.append(heading, ...held.map(entry => entryNode(entry, width)));
        nodes.push(group);
      }
    }
    list.replaceChildren(...nodes);
    if (top > 0) list.scrollTop = top;
    const drawn = entryNodes();
    const stop = drawn.find(node => node.getAttribute("data-z75-entry") === view.place) ??
      drawn.find(node => node.getAttribute("aria-current") === "true") ?? drawn[0];
    if (stop) stop.tabIndex = 0;
    if (hadFocus) (stop ?? list.querySelector(".z75-retry"))?.focus({ preventScroll: true });
  }

  return {
    root, render,
    remeasure() { measure.forget(); fitted = new WeakMap(); render(); },
    selected: () => read.status?.entries.find(entry => entryKey(entry) === view.selected),
    closeMenu: () => closeMenu(false),
    dispose() {
      closeMenu(false);
      document.removeEventListener("pointerdown", outside, true);
      root.remove();
    },
  };
}

function textPoint(document, prose, offset, end) {
  const walker = document.createTreeWalker(prose, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (offset < node.data.length || end && offset === node.data.length) return [node, offset];
    offset -= node.data.length;
  }
  return null;
}

/** The entry's words where they stand in the script, or null while the page shows other words. */
export function entryRange(document, script, entry) {
  const row = script.activeDraft.blocks.find(({ id }) => id === entry.rowId);
  const prose = document.querySelector(`#z20-script [data-prose="${CSS.escape(entry.rowId)}"]`);
  const from = row?.tokens?.find(({ id }) => id === entry.startTokenId), to = row?.tokens?.find(({ id }) => id === entry.endTokenId);
  if (!prose || !from || !to || prose.textContent !== row.text) return null;
  return proseRange(document, prose, from.startOffset, to.endOffset);
}

export function proseRange(document, prose, from, to) {
  if (from >= to) return null;
  const start = textPoint(document, prose, from, false), end = textPoint(document, prose, to, true);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  return { range, prose };
}

/** One box for each line of the words. */
export function lineBoxes(range) {
  const lines = [];
  for (const { left, right, top, bottom } of range.getClientRects()) {
    if (right - left < 0.5) continue;
    const line = lines.find(other => Math.abs((other.top + other.bottom) / 2 - (top + bottom) / 2) < 6);
    if (line) Object.assign(line, { left: Math.min(line.left, left), right: Math.max(line.right, right),
      top: Math.min(line.top, top), bottom: Math.max(line.bottom, bottom) });
    else lines.push({ left, right, top, bottom });
  }
  return lines;
}
