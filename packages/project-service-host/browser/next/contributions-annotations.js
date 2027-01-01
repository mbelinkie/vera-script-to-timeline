// #791: consume only #788's authorized, bounded projection. No authoring
// mutations, reconstructed history, editor DOM wrapping, or selection writes.
const streamOrder = { live: 0, document: 1, comment: 2 };
const highlightName = "vera-contribution";
const surfaceName = kind => ({ script: "Script", stash: "Stash", comment: "Comments" })[kind] ?? "Unknown surface";
const trusted = record => record?.origin === "user" && !!record.actorId &&
  ["entity", "comment"].includes(record.evidence?.kind);
const recordFor = (ref, part) => ref.records.find(record => trusted(record) &&
  record.actorId === ref.actorId && record.semanticId === part.semanticId &&
  (record.evidence.kind === "comment" ? part.collection === "comment" :
    (record.evidence.after ?? record.evidence.before)?.collection === part.collection));

function cursorCompare(a, b) {
  return streamOrder[a.stream] - streamOrder[b.stream] || a.position - b.position || a.ordinal - b.ordinal;
}

function trail(projection) {
  const entries = new Map();
  for (const ref of projection.visibleReferences) {
    if (!trusted(ref) || !ref.referenceId || !Array.isArray(ref.records) || !Array.isArray(ref.parts)) continue;
    const parts = ref.parts.filter(part => recordFor(ref, part));
    if (parts.length) entries.set(ref.referenceId, { id: ref.referenceId, ref, parts, summary: null,
      cursor: ref.records.filter(trusted).map(r => r.sourceCursor).sort(cursorCompare)[0] });
  }
  for (const summary of projection.overwrittenSummaries) {
    const records = summary.records?.filter(r => trusted(r) && r.actorId === summary.actorId);
    if (!records?.length || !summary.referenceId) continue;
    const existing = entries.get(summary.referenceId);
    if (existing) existing.summary = summary;
    else entries.set(summary.referenceId, { id: summary.referenceId, ref: null, parts: [], summary,
      cursor: records.map(r => r.sourceCursor).sort(cursorCompare)[0] });
  }
  return [...entries.values()].sort((a, b) => cursorCompare(a.cursor, b.cursor));
}

function targetFor(entry, part) {
  const record = recordFor(entry.ref, part);
  if (part.state !== "current" || !record) return null;
  if (record.evidence.kind === "comment") {
    // Message edits must not land on a different message or the narration
    // anchor. Thread-only operations deliberately target the thread.
    return { kind: "comment", id: record.evidence.message?.id ?? record.semanticId, part };
  }
  return part.location ? { kind: part.location.surface, id: part.semanticId, part } : null;
}

function wordValue(text, part) {
  const token = text?.tokens.find(item => "word:" + item.id === part.part);
  return token ? text.value.slice(token.startOffset, token.endOffset) : null;
}

function priorPosition(location) {
  return location ? "Former position in " + surfaceName(location.surface) + " (item " + (location.index + 1) + ")" :
    "Original position unavailable";
}

// The host supplies exact element/Range targets from its rendered semantic
// IDs and projected UTF-16 intervals. Never fall back to a whole card/row for
// a property or word when the exact target cannot be resolved.
export function mountContributionAnnotations({
  root, projection, locateTarget, revealTarget, active = true, sorting = false, embedded = false,
}) {
  const doc = root.ownerDocument, win = doc.defaultView;
  if (root.isContentEditable || root.closest("[contenteditable]:not([contenteditable=false])")) {
    throw new Error("Contribution annotations require a non-editable host.");
  }
  const make = (tag, className, text = "") => {
    const element = doc.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const panel = make("section", "contribution-annotations");
  panel.setAttribute("aria-label", "Contribution trail");
  panel.contentEditable = "false";
  const controls = make("div", "contribution-trail-controls");
  const button = (text, action) => {
    const el = make("button", "", text);
    el.type = "button";
    el.addEventListener("click", action);
    return el;
  };
  const previous = button("Previous change", () => step(-1));
  const next = button("Next change", () => step(1));
  const status = make("span", "contribution-trail-status");
  status.setAttribute("aria-live", "polite");
  const description = make("span", "contribution-trail-description");
  description.setAttribute("aria-live", "polite");
  controls.append(previous, status, next, description);
  const evidence = make("div", "contribution-evidence-list");
  const indicators = make("div", "contribution-indicators");
  const directions = ["above", "below", "other"];
  const destinations = new Map();
  const indicatorButtons = directions.map(direction => {
    const el = button("", () => {
      const item = destinations.get(direction)?.[0];
      if (item) select(item.entry.id, item.target);
    });
    indicators.append(el);
    return el;
  });
  const alert = make("p", "contribution-sorting-alert");
  alert.setAttribute("role", "status");
  const layer = make("div", "contribution-annotation-layer");
  layer.setAttribute("aria-hidden", "true");
  panel.append(alert, controls, indicators, evidence, layer);
  root.append(panel);

  let entries = [], selected = null, frame = 0, disposed = false, highlight = null;
  const enabled = () => !disposed && active && !sorting && projection.coverage !== "unavailable";
  const clearMarks = () => {
    if (highlight && win.CSS?.highlights?.get(highlightName) === highlight) {
      win.CSS.highlights.delete(highlightName);
    }
    highlight = null;
    layer.replaceChildren();
  };
  const targets = (entry, includeAddedRowWords = false) => entry.parts.filter(part =>
    (includeAddedRowWords && part.collection === "row" && part.interval && part.part.startsWith("word:")) || !entry.parts.some(other =>
    other !== part && other.state === "current" && other.part === "entity" &&
    other.semanticId === part.semanticId && other.collection === part.collection))
    .map(part => targetFor(entry, part)).filter(Boolean)
    .sort((a, b) => Number(b.part.semanticId === entry.ref.semanticId) -
      Number(a.part.semanticId === entry.ref.semanticId));

  function resolve(entry, target) {
    let value;
    try { value = locateTarget(target.kind, target.id, target.part); }
    catch { return null; } // stale DOM/offset: the position is not proven
    if (!value) return null;
    const isRange = value instanceof win.Range;
    if (target.part.interval) {
      // Reject a stale or overly broad word locator rather than coloring
      // unchanged narration. The supplied interval is in the current text.
      const expected = wordValue(recordFor(entry.ref, target.part)?.evidence.afterText, target.part);
      if (!isRange || value.collapsed || expected === null || value.toString() !== expected) return null;
    } else if (isRange) {
      // Property and whole-item locators use the precise existing element.
      return null;
    }
    const element = isRange ? value.commonAncestorContainer :
      value instanceof win.Element ? value : null;
    return element?.isConnected && element.ownerDocument === doc ? value : null;
  }

  // A row outline describes the addition, but its fill must not claim text
  // that is outside the contributor's surviving, resolved word ranges.
  function mixedAddedRow(entry, row, words) {
    if (!words.length) return !!entry.summary;
    if (!(row instanceof win.Element)) return true;
    let editor = null, uncovered;
    for (const { value: range } of words) {
      if (!(range instanceof win.Range)) continue;
      const ancestor = range.commonAncestorContainer;
      const editable = (ancestor.nodeType === 1 ? ancestor : ancestor.parentElement)?.closest("[contenteditable]");
      if (!editable?.isContentEditable || !row.contains(editable) || (editor && editor !== editable)) return true;
      if (!editor) {
        editor = editable;
        uncovered = editor.textContent.split("");
      }
      const prefix = doc.createRange();
      prefix.selectNodeContents(editor);
      prefix.setEnd(range.startContainer, range.startOffset);
      const start = prefix.toString().length;
      uncovered.fill(" ", start, start + range.toString().length);
    }
    return !editor || /\S/.test(uncovered.join(""));
  }

  // Neighboring words read as one phrase (r36), so the space between them is tinted too.
  function joined(ranges) {
    const result = [];
    for (const range of [...ranges].sort((a, b) => a.compareBoundaryPoints(win.Range.START_TO_START, b))) {
      const last = result.at(-1);
      if (last) {
        const between = doc.createRange();
        between.setStart(last.endContainer, last.endOffset);
        between.setEnd(range.startContainer, range.startOffset);
        const prose = node => (node.nodeType === 1 ? node : node.parentElement)?.closest("[data-prose]");
        if (!between.toString().trim() && prose(last.endContainer) === prose(range.startContainer)) {
          if (last.compareBoundaryPoints(win.Range.END_TO_END, range) < 0) last.setEnd(range.endContainer, range.endOffset);
          continue;
        }
      }
      result.push(range.cloneRange());
    }
    return result;
  }

  function bounds(value) {
    if (!value) return null;
    const rect = value.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    let clip = { top: 0, left: 0, right: win.innerWidth, bottom: win.innerHeight };
    let el = value instanceof win.Range ? value.commonAncestorContainer : value;
    if (el.nodeType !== 1) el = el.parentElement;
    for (let parent = el?.parentElement; parent; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent), box = parent.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
        clip.top = Math.max(clip.top, box.top); clip.bottom = Math.min(clip.bottom, box.bottom);
      }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
        clip.left = Math.max(clip.left, box.left); clip.right = Math.min(clip.right, box.right);
      }
    }
    if (rect.bottom <= clip.top) return { direction: "above" };
    if (rect.top >= clip.bottom) return { direction: "below" };
    const top = Math.max(rect.top, clip.top), left = Math.max(rect.left, clip.left);
    const right = Math.min(rect.right, clip.right), bottom = Math.min(rect.bottom, clip.bottom);
    return right > left && bottom > top ? { top, left, width: right-left, height: bottom-top } : null;
  }

  function paint() {
    frame = 0;
    clearMarks();
    destinations.clear();
    if (!enabled()) return;
    const ranges = [];
    for (const entry of entries) {
      const resolved = targets(entry, true).map(target => ({ target, value: resolve(entry, target) }));
      const mixedRows = new Map();
      for (const { target, value } of resolved) {
        if (target.part.collection !== "row" || target.part.part !== "entity") continue;
        const words = resolved.filter(item => item.target.part.collection === "row" && item.target.id === target.id &&
          item.target.part.interval && item.target.part.part.startsWith("word:"));
        mixedRows.set(target.id, mixedAddedRow(entry, value, words));
      }
      for (const { target, value } of resolved) {
        const mixed = target.part.collection === "row" ? mixedRows.get(target.id) : undefined;
        if (embedded) { if (value instanceof win.Range) ranges.push(value); continue; }
        if (mixed === false && target.part.interval && target.part.part.startsWith("word:")) continue;
        const box = bounds(value);
        if (!box || box.direction) {
          const direction = box?.direction ?? "other";
          const list = destinations.get(direction) ?? [];
          if (!list.some(item => item.entry.id === entry.id && item.target.kind === target.kind)) {
            list.push({ entry, target }); destinations.set(direction, list);
          }
          continue;
        }
        if (value instanceof win.Range) { ranges.push(value); continue; }
        const mark = make("div", "contribution-mark");
        mark.dataset.part = target.part.part;
        mark.dataset.reference = entry.id;
        mark.classList.toggle("contribution-move", target.part.part === "location");
        mark.classList.toggle("contribution-whole", ["entity", "payload"].includes(target.part.part) &&
          !(target.part.part === "entity" && mixed));
        Object.assign(mark.style, { top: box.top+"px", left: box.left+"px",
          width: box.width+"px", height: box.height+"px" });
        layer.append(mark);
      }
    }
    if (ranges.length && win.Highlight && win.CSS?.highlights) {
      highlight = new win.Highlight(...(embedded ? joined(ranges) : ranges));
      win.CSS.highlights.set(highlightName, highlight);
    }
    directions.forEach((direction, i) => {
      const list = destinations.get(direction) ?? [];
      const el = indicatorButtons[i];
      if (!list.length && doc.activeElement === el) next.focus({ preventScroll: true });
      el.hidden = !list.length;
      if (list.length) {
        const count = new Set(list.map(item => item.entry.id)).size;
        el.textContent = count + (count === 1 ? " change " : " changes ") +
          (direction === "other" ? "offscreen · first in " + surfaceName(list[0].target.kind) : direction);
      }
    });
  }

  function refresh() {
    if (!disposed && !frame) frame = win.requestAnimationFrame(paint);
  }

  function authorName(entry) {
    const id = entry.ref?.actorId ?? entry.summary.actorId;
    return projection.contributors.find(person => person.actorId === id)?.displayName ?? id;
  }

  function renderEvidence(entry) {
    const list = make("div", "contribution-evidence");
    list.dataset.reference = entry.id;
    const author = authorName(entry);
    if (entry.summary) {
      list.append(make("p", "contribution-overwritten", author + " · " + entry.summary.text));
    }
    if (entry.ref) {
      for (const part of entry.parts) {
        const record = recordFor(entry.ref, part);
        if (part.state === "removed") {
          const removed = make("div", "contribution-removed");
          const row = part.collection === "row" && part.part === "entity";
          removed.append(make("strong", "", (row ? "REMOVED · ROW" : "Removed " +
            (part.part.startsWith("word:") ? "word" : part.collection)) + " · " + author + " · " + record.occurredAt));
          const before = record.evidence.beforeText;
          const former = part.part.startsWith("word:") ? wordValue(before, part) :
            record.evidence.kind === "entity" ? before?.value : record.evidence.message?.body;
          if (former) removed.append(make("del", "", former));
          else removed.append(make("span", "", "Former content details unavailable"));
          removed.append(make("small", "", priorPosition(part.location)));
          list.append(removed);
        } else if (part.state === "unknown") {
          list.append(make("p", "", "Current position unavailable · " + author + " · " + part.collection));
        } else if (part.part === "location" && part.state === "current") {
          list.append(make("p", "contribution-move-origin",
            "Moved · " + priorPosition(record.evidence.before) + " → " + surfaceName(part.location?.surface)));
        }
      }
    }
    return list.childElementCount ? list : null;
  }

  function render() {
    const on = enabled(), current = entries.findIndex(item => item.id === selected);
    panel.hidden = !active && !sorting;
    alert.hidden = embedded || !sorting && (!active || projection.coverage !== "unavailable");
    alert.textContent = sorting ? "Contributions paused while Sorting changes are pending. " +
      projection.pendingCount + " pending." : "Contributions unavailable.";
    controls.hidden = !on || embedded;
    indicators.hidden = evidence.hidden = !on || embedded;
    previous.disabled = next.disabled = entries.length === 0;
    status.textContent = entries.length ? (current + 1) + " of " + entries.length : "No changes to show";
    const entry = entries[current];
    const firstTarget = entry && targets(entry)[0];
    description.textContent = entry ? authorName(entry) + " · " +
      (entry.ref ? entry.ref.changeKind + " · " + (firstTarget ? surfaceName(firstTarget.kind) : "Comparison evidence") :
        "Overwritten contribution") : "";
    evidence.replaceChildren();
    if (on) {
      if (!embedded) for (const entry of entries) {
        const item = renderEvidence(entry);
        if (!item) continue;
        item.classList.toggle("contribution-evidence-selected", entry.id === selected);
        evidence.append(item);
      }
      refresh();
    } else {
      clearMarks();
      for (const el of indicatorButtons) el.hidden = true;
    }
  }

  function select(id, preferred) {
    if (!enabled()) return;
    const entry = entries.find(item => item.id === id);
    if (!entry) return;
    selected = id;
    const target = preferred ?? targets(entry)[0];
    if (target) revealTarget(target.kind, target.id, target.part);
    render();
    // Evidence stays outside the editor and never creates a DOM selection.
    if (!target) [...evidence.children].find(el => el.dataset.reference === id)?.scrollIntoView({ block: "nearest" });
  }

  function step(delta) {
    if (!enabled() || !entries.length) return;
    const i = entries.findIndex(item => item.id === selected);
    select(entries[(i + delta + entries.length) % entries.length].id);
  }

  function update(context = {}) {
    if (disposed) return;
    if (context.projection !== undefined) projection = context.projection;
    if (context.active !== undefined) active = context.active;
    if (context.sorting !== undefined) sorting = context.sorting;
    entries = trail(projection);
    if (!entries.some(item => item.id === selected)) selected = entries[0]?.id ?? null;
    render();
  }
  win.addEventListener("resize", refresh);
  doc.addEventListener("scroll", refresh, true);
  update();
  return {
    update, refresh,
    focusReference(reference) { select(reference.referenceId); },
    destroy() {
      disposed = true;
      if (frame) win.cancelAnimationFrame(frame);
      win.removeEventListener("resize", refresh);
      doc.removeEventListener("scroll", refresh, true);
      clearMarks();
      panel.remove();
    },
  };
}
