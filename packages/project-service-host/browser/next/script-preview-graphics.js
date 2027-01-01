// Titles and graphics over the script preview's picture (#1923): their real words, in one plain style, on their attached
// words. The player says which frame is on screen; nothing here keeps time. Resolve draws the real templates.
import { checkTable } from "../table-paste.js";
import { citationParts } from "./z42-quote-model.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";
import { tableGroups } from "./z73-table-model.js";
import { QUOTE_SIZES, isBuiltInQuote, createEv24Quote, sizeQuoteBorder, animateQuote } from "./script-preview-quote.js";

/** Text shrinks to this share of its size, then ends with an ellipsis. */
const SMALLEST = 0.5, SMALLEST_WALL = 0.3, STEP = 0.05;
/** The most of one table cell that is kept once shrinking was not enough. */
const LONG_CELL = 24;
/** Countdown pictures are drawn at the preview's own size, a second ahead of time. */
const COUNTDOWN_WIDTH = 960, COUNTDOWN_AHEAD = 24, COUNTDOWN_READS = 4;
/** Bottom to top. */
const ORDER = ["wall", "countdown", "table", "quote_box", "photo_credit", "lower_third"];

/** Everything to draw, from the plan: its graphics, and each Wall of Text, which the plan lists as a picture. */
export function previewGraphics(plan) {
  const pictures = new Map(plan.pictures.map(picture => [picture.id, picture]));
  const walls = plan.shots.flatMap(shot => {
    const picture = pictures.get(shot.pictureId);
    if (picture?.kind !== "wall_of_text") return [];
    const text = picture.source?.text ?? "";
    return [{ id: `wall:${picture.id}:${shot.startFrame}`, kind: "wall", startFrame: shot.startFrame, endFrame: shot.endFrame, text,
      card: text.trim() ? null : "Wall of Text: no text yet" }];
  });
  return [...walls, ...plan.graphics].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/**
 * `picture` is the element the player fills. `countdown(ordinal, signal)` reads one PNG of the Producer's artwork, counted
 * from one.
 */
export function createPreviewGraphics({ picture, countdown, columnsOf = pinnedTableSchema }) {
  const { ownerDocument: document } = picture, view = document.defaultView;
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const root = make("div", "preview-graphics");
  picture.append(root);
  let items = [], frame = 0;
  /** What is drawn now, by graphic id, with the content it was drawn from. */
  const shown = new Map();

  const drawings = {
    wall(item) {
      const panel = make("div", "preview-wall");
      panel.append(make("p", "preview-long", item.text));
      return panel;
    },
    lower_third(item) {
      const panel = make("div", "preview-lower-third");
      item.lines.forEach((line, at) => { if (line.trim()) panel.append(make("p", at ? "preview-long" : "preview-strong preview-long", line)); });
      return panel;
    },
    quote_box(item) {
      if (isBuiltInQuote(item)) return createEv24Quote(document, make, item);
      const panel = make("div", "preview-panel preview-quote");
      panel.append(make("p", "preview-strong preview-long", item.quote));
      const speaker = [item.speaker, item.speakerTitle].map(text => text.trim()).filter(Boolean).join(", ");
      if (speaker) panel.append(make("p", "preview-speaker preview-long", speaker));
      if (item.citation.trim()) {
        const { before, italic, after } = citationParts(item.citation, item.italicSpan), line = make("p", "preview-citation preview-long");
        line.append(before, make("i", "", italic), after);
        panel.append(line);
      }
      return panel;
    },
    table(item) {
      const panel = make("div", "preview-panel preview-table"), values = item.table;
      if (values.title.trim()) panel.append(make("p", "preview-strong preview-long", values.title));
      const check = columnsOf ? checkTable(values.tableData, values.layout, columnsOf.limits) : null;
      const groups = make("div", "preview-tables");
      for (const { header, body } of tableGroups(values, check?.ok ? check.layout : values.layout)) {
        const table = make("table"), head = make("tr");
        for (const cell of header) head.append(make("th", "", cell));
        table.append(head);
        for (const { cells, index } of body) {
          const row = make("tr", values.highlightRows.includes(index) ? "preview-highlight" : "");
          for (const cell of cells) row.append(make("td", "", cell));
          table.append(row);
        }
        groups.append(table);
      }
      panel.append(groups);
      return panel;
    },
    photo_credit: item => { const panel = make("div", "preview-credit"); panel.append(make("p", "preview-long", item.text)); return panel; },
    countdown() {
      const panel = make("div", "preview-countdown"), canvas = make("canvas");
      canvas.width = COUNTDOWN_WIDTH;
      canvas.height = COUNTDOWN_WIDTH * 9 / 16;
      panel.append(canvas);
      return panel;
    },
  };
  /** An empty graphic says its name where it would be. */
  function named(item, text) {
    const place = { wall: "preview-wall", lower_third: "preview-lower-third", photo_credit: "preview-credit" }[item.kind] ?? "preview-panel";
    const panel = make("div", place);
    panel.append(make("p", "preview-missing", text));
    return panel;
  }

  // ---- fitting

  function nameSpills(name) {
    // A right-aligned, nonwrapping name can overflow to the left of its scrollable area.
    const range = document.createRange();
    range.selectNodeContents(name);
    return range.getBoundingClientRect().width > name.getBoundingClientRect().width + .01;
  }
  const spills = panel => panel.scrollHeight > panel.clientHeight + 1 || panel.scrollWidth > panel.clientWidth + 1 ||
    [...panel.querySelectorAll(".preview-ev24-attribution .preview-speaker")].some(nameSpills);
  function fit(drawn) {
    const { element, item } = drawn;
    if (item.kind === "countdown" || !root.clientHeight) return;
    for (const [node, content] of drawn.shortened ?? []) node.replaceChildren(...content);
    drawn.shortened = new Map();
    for (const row of element.querySelectorAll("tr[hidden]")) row.hidden = false;
    element.querySelector(".preview-more")?.remove();
    if (isBuiltInQuote(item)) {
      // Restore full text before trying the native size candidates, in order. Only then shorten.
      for (const size of QUOTE_SIZES) {
        element.style.setProperty("--quote-size", size);
        if (!spills(element)) { sizeQuoteBorder(element); return; }
      }
      const shorten = (node, overflows) => {
        const original = [...node.childNodes], points = Array.from(node.textContent);
        drawn.shortened.set(node, original);
        // Preserve the citation's saved italic span even when shortening it.
        const render = count => {
          let remaining = count;
          const parts = [];
          for (const child of original) {
            const chars = Array.from(child.textContent), kept = chars.slice(0, remaining).join("");
            remaining -= Math.min(remaining, chars.length);
            if (!kept) continue;
            const copy = child.cloneNode(false);
            copy.textContent = kept;
            parts.push(copy);
          }
          node.replaceChildren(...parts, "…");
        };
        let low = 0, high = points.length;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          render(middle);
          if (overflows()) high = middle - 1; else low = middle;
        }
        render(low);
      };
      // Width overflow from the one-line attribution is independent of the quote's height.
      // Resolve it before considering the body, and measure the name alone while shortening it.
      const name = element.querySelector(".preview-ev24-attribution .preview-speaker");
      if (name && nameSpills(name)) shorten(name, () => nameSpills(name));
      for (const node of [...element.querySelectorAll(".preview-long")].filter(node => node !== name).sort((a, b) => b.textContent.length - a.textContent.length)) {
        if (!spills(element)) break;
        shorten(node, () => spills(element));
      }
      sizeQuoteBorder(element);
      return;
    }
    const least = item.kind === "wall" ? SMALLEST_WALL : SMALLEST;
    let size = 1;
    element.style.setProperty("--fit", size);
    while (spills(element) && size > least) { size = Math.max(least, size - STEP); element.style.setProperty("--fit", size); }
    if (!spills(element)) return;
    // As small as it is allowed to be: shorten the longest text first, a table's cells before its title.
    const keep = node => { if (!drawn.shortened.has(node)) drawn.shortened.set(node, [...node.childNodes]); };
    for (const cell of element.querySelectorAll("th, td")) {
      const points = Array.from(cell.textContent);
      if (points.length > LONG_CELL) { keep(cell); cell.textContent = points.slice(0, LONG_CELL).join("").trimEnd() + "…"; }
    }
    const tables = element.querySelector(".preview-tables");
    if (tables && spills(element)) {
      tables.after(make("p", "preview-more", "…"));
      const rows = [...tables.querySelectorAll("table")].flatMap(table => [...table.rows].slice(1));
      // From the bottom, but a highlighted row goes last: it is the one the words are about.
      const order = rows.sort((a, b) => a.classList.contains("preview-highlight") - b.classList.contains("preview-highlight") || b.rowIndex - a.rowIndex);
      for (const row of order.slice(0, -1)) { if (!spills(element)) break; row.hidden = true; }
    }
    for (const node of [...element.querySelectorAll(".preview-long")].sort((a, b) => b.textContent.length - a.textContent.length)) {
      if (!spills(element)) return;
      const points = Array.from(node.textContent);
      keep(node);
      let low = 0, high = points.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        node.textContent = points.slice(0, middle).join("").trimEnd() + "…";
        if (spills(element)) high = middle - 1; else low = middle;
      }
      node.textContent = points.slice(0, low).join("").trimEnd() + "…";
    }
  }
  const sizes = new view.ResizeObserver(() => { for (const drawn of shown.values()) fit(drawn); });
  sizes.observe(root);

  // ---- the countdown's pictures

  /** By ordinal: a drawn picture, a read under way, or when to try a failed one again. */
  const pictures = new Map(), reads = new Map(), failed = new Map();
  let closed = false, rate = 24, slowness = 0, moved = 0, timer = null;
  const ordinalAt = (item, at) => item.assetRange.startFrame + at - item.startFrame + 1;
  function later(wait) {
    view.clearTimeout(timer);
    timer = view.setTimeout(() => { if (!closed) keepCountdown(); }, wait);
  }
  function keepCountdown() {
    const item = items.find(graphic => graphic.kind === "countdown" && graphic.startFrame - COUNTDOWN_AHEAD <= frame && frame < graphic.endFrame);
    const from = item ? ordinalAt(item, Math.max(frame, item.startFrame)) : 1;
    const to = item ? Math.min(from + COUNTDOWN_AHEAD, item.assetRange.endFrame) : 0;
    // A late picture is still newer than the one on screen, so the newest one reached stays, and so do reads just passed.
    const newest = Math.max(0, ...[...pictures.keys()].filter(ordinal => ordinal <= from));
    for (const [ordinal, image] of pictures) if (ordinal > to || ordinal < newest) { image.close(); pictures.delete(ordinal); }
    for (const [ordinal, read] of reads) if (ordinal > to || ordinal < from - COUNTDOWN_AHEAD) { read.abort(); reads.delete(ordinal); }
    for (const ordinal of failed.keys()) if (ordinal < from || ordinal > to) failed.delete(ordinal);
    if (!item) return;
    const now = view.performance.now(), moving = now - moved < 200;
    // When reading is slower than playing, read every second or third picture rather than fall behind on all of them.
    const every = Math.max(1, Math.ceil(slowness / 1000 * rate / COUNTDOWN_READS));
    if (moving && every > 1) later(220);
    for (let ordinal = from; ordinal <= to && reads.size < COUNTDOWN_READS; ordinal += 1) {
      if (pictures.has(ordinal) || reads.has(ordinal) || (failed.get(ordinal)?.at ?? 0) > now) continue;
      // The last one always: the count ends on the cut.
      if (every > 1 && moving && ordinal % every && ordinal !== item.assetRange.endFrame) continue;
      void read(ordinal);
    }
  }
  async function read(ordinal) {
    const controller = new AbortController(), began = view.performance.now();
    reads.set(ordinal, controller);
    let image = null;
    try {
      const blob = await countdown(ordinal, controller.signal);
      image = await view.createImageBitmap(blob, { resizeWidth: COUNTDOWN_WIDTH, resizeHeight: COUNTDOWN_WIDTH * 9 / 16 });
    } catch { /* Tried again below. */ }
    if (closed || controller.signal.aborted) { image?.close(); return; }
    reads.delete(ordinal);
    if (image) {
      const took = view.performance.now() - began;
      slowness = slowness ? slowness * 0.7 + took * 0.3 : took;
      failed.delete(ordinal);
      pictures.set(ordinal, image);
    } else {
      const wait = 1000 * 2 ** Math.min(4, failed.get(ordinal)?.tries ?? 0);
      failed.set(ordinal, { tries: (failed.get(ordinal)?.tries ?? 0) + 1, at: view.performance.now() + wait });
      later(wait + 10);
    }
    draw();
  }
  function drawCountdown({ element, item }) {
    const wanted = ordinalAt(item, frame);
    let at = wanted;
    while (at > item.assetRange.startFrame && !pictures.get(at)) at -= 1;
    const image = pictures.get(at), canvas = element.querySelector("canvas");
    if (image && canvas.dataset.ordinal !== String(at)) {
      canvas.dataset.ordinal = String(at);
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    // Nothing of the artwork could be read: say what belongs here, over the picture rather than instead of it.
    const missing = !image && !canvas.dataset.ordinal && failed.has(wanted);
    const label = element.querySelector(".preview-missing");
    if (missing && !label) element.append(make("p", "preview-missing", "Countdown: couldn’t load the artwork"));
    else if (!missing) label?.remove();
  }

  // ---- what is on screen

  function draw() {
    const now = new Map(items.filter(item => item.startFrame <= frame && frame < item.endFrame).map(item => [item.id, item]));
    for (const [id, drawn] of shown) {
      const item = now.get(id);
      if (item && JSON.stringify(item) === drawn.content) continue;
      drawn.element.remove();
      shown.delete(id);
    }
    for (const [id, item] of now) {
      let drawn = shown.get(id);
      if (!drawn) {
        const element = item.card ? named(item, item.card) : drawings[item.kind](item);
        element.dataset.graphic = item.kind;
        drawn = { element, item, content: JSON.stringify(item) };
        shown.set(id, drawn);
        const above = [...root.children].find(other => ORDER.indexOf(other.dataset.graphic) > ORDER.indexOf(item.kind));
        root.insertBefore(element, above ?? null);
        fit(drawn);
      }
      if (item.kind === "countdown") drawCountdown(drawn);
      if (isBuiltInQuote(item)) animateQuote(drawn.element, item, frame);
      if (item.kind === "table") drawn.element.toggleAttribute("data-highlighted", item.highlightFrame === null || frame >= item.highlightFrame);
    }
    keepCountdown();
  }
  // Text measured in a stand-in font can be too small or too big; measure again in the page's own.
  const refit = () => { if (!closed) for (const drawn of shown.values()) fit(drawn); };
  void document.fonts?.ready.then(refit);
  document.fonts?.addEventListener("loadingdone", refit);

  return {
    load(plan) { items = previewGraphics(plan); rate = plan.frameRate.numerator / plan.frameRate.denominator; draw(); },
    show(next) { if (next !== frame) { frame = next; moved = view.performance.now(); draw(); } },
    /** The artwork changed: read it again. */
    forgetCountdown() {
      for (const read of reads.values()) read.abort();
      for (const image of pictures.values()) image.close();
      reads.clear();
      failed.clear();
      pictures.clear();
      for (const { element } of shown.values()) delete element.querySelector("canvas")?.dataset.ordinal;
      draw();
    },
    close() {
      closed = true;
      view.clearTimeout(timer);
      sizes.disconnect();
      document.fonts?.removeEventListener("loadingdone", refit);
      for (const read of reads.values()) read.abort();
      for (const image of pictures.values()) image.close();
      root.remove();
    },
  };
}
