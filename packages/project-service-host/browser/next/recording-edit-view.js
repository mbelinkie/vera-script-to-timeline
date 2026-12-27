import { commonShotDate, heldWords } from "./recording-edit-hold-model.js";
import { proseRange, lineBoxes } from "./z75-recording.js";
import { cssZoom } from "./z34-connectors.js";

const quote = text => "“" + text + "”";
export function shotDate(date, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date ?? "")) return null;
  const [year, month, day] = date.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return months[month - 1] && day > 0 && day <= 31
    ? day + " " + months[month - 1] + (year === now.getFullYear() ? "" : " " + year) : null;
}

export function confirmationCopy(touched, now) {
  const count = touched.length, removed = touched.filter(item => item.effect === "removed").length;
  if (!count) return { title: "Checking recording status…", detail: "Your edit has not been applied yet." };
  if (removed === count) return count === 1
    ? { title: "Remove a recorded sentence?", detail: "The recording is kept, and you can put the sentence back from the row menu." }
    : { title: "Remove " + count + " recorded sentences?", detail: "The recordings are kept, and you can put the sentences back from the row menu." };
  const date = shotDate(commonShotDate(touched), now);
  if (removed) return { title: "Change " + count + " recorded sentences?",
    detail: (date ? "These sentences were recorded on " + date + ". " : "") +
      "Changed sentences switch to temporary voiceover until they’re recorded again. The original recordings are kept; restore changed sentences from the margin and removed sentences from the row menu." };
  if (count === 1) return { title: "Change a recorded sentence?",
    detail: (date ? "This sentence was recorded on " + date + ". " : "") +
      "If you change it, it switches to temporary voiceover until it’s recorded again. The original recording is kept, and you can restore it from the margin." };
  return { title: "Change " + count + " recorded sentences?",
    detail: (date ? "These sentences were recorded on " + date + ". " : "") +
      "If you change them, " + ({2:"both",3:"all three",4:"all four",5:"all five"}[count] ?? "all " + count) +
      " switch to temporary voiceover until they’re recorded again. The original recordings are kept, and you can restore each one from the margin." };
}

export function editSummary(draft, width = Infinity, measure = text => text.length) {
  const edit = heldWords(draft.before, draft.after);
  if (!edit) return "";
  const old = edit.old ? edit.old.split(" ") : [], next = edit.next ? edit.next.split(" ") : [];
  const shorten = (words, limit) => words.length <= limit ? words.join(" ") :
    limit < 2 ? words[0] + " …" : [...words.slice(0, Math.ceil(limit / 2)), "…", ...words.slice(-Math.floor(limit / 2))].join(" ");
  const format = (a, b) => edit.kind === "adding" ? "Adding " + quote(b) : edit.kind === "removing" ? "Removing " + quote(a) : quote(a) + " → " + quote(b);
  const fits = text => {
    let lines = 1, line = "";
    for (const word of text.split(" ")) {
      if (measure(word) > width) return false;
      const joined = line ? line + " " + word : word;
      if (measure(joined) > width) { lines++; line = word; } else line = joined;
    }
    return lines <= 2;
  };
  const full = format(edit.old, edit.next);
  if (width === Infinity || (old.length + next.length <= 160 && fits(full))) return full;
  for (let limit = Math.min(80, Math.max(old.length, next.length)); limit >= 1; limit--) {
    const text = format(shorten(old, limit), shorten(next, limit));
    if (fits(text)) return text;
  }
  // Very long indivisible words wrap rather than losing the direction of edit.
  return format(shorten(old, 1), shorten(next, 1));
}

// Semantic nonspoken tokens divide the decoration into separate spans. No
// literal bracket heuristic and no extra editable text or DOM wrappers.
export function sentenceSpans(row, sentence) {
  const tokens = row?.tokens ?? [];
  const start = tokens.findIndex(t => t.id === sentence.startTokenId), end = tokens.findIndex(t => t.id === sentence.endTokenId);
  if (start < 0 || end < start || row.plainDirection) return [];
  const spans = [];
  let span;
  for (const token of tokens.slice(start, end + 1)) {
    if (token.spoken === false) { span = null; continue; }
    if (!span) spans.push(span = [token.startOffset, token.endOffset]);
    else span[1] = token.endOffset;
  }
  return spans;
}

// Map original sentence bounds through the private edit, including inserted
// words. This mapping is for paint only; the server decides affected sentences.
export function draftSpan(span, before, after) {
  let from = 0, suffix = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  while (suffix < before.length - from && suffix < after.length - from && before.at(-1-suffix) === after.at(-1-suffix)) suffix++;
  const oldEnd = before.length - suffix, newEnd = after.length - suffix;
  const map = (at, end) => at <= from ? at :
    at >= oldEnd ? at + newEnd - oldEnd : end ? newEnd : from;
  if (from === oldEnd) return [span[0] <= from ? span[0] : span[0] + newEnd - oldEnd,
    span[1] < from ? span[1] : span[1] + newEnd - oldEnd];
  return [map(span[0], false), map(span[1], true)];
}

export function markerCopy(sentence) {
  return sentence.availability === "offline"
    ? "Temporary voiceover is in use. The original recording is offline."
    : "Temporary voiceover is in use. The original recording is kept. Click to compare or restore.";
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createConfirmation(document, edits, preference) {
  const root = element(document, "section", "recording-confirmation");
  root.setAttribute("aria-label", "Recorded sentence edit");
  const title = element(document, "strong", "recording-confirmation-title");
  title.setAttribute("role", "status");
  const summary = element(document, "div", "recording-confirmation-summary");
  const detail = element(document, "p", "recording-confirmation-detail");
  const controls = element(document, "div", "recording-confirmation-controls");
  const label = element(document, "label", "recording-confirmation-preference");
  const checkbox = element(document, "input"); checkbox.type = "checkbox";
  label.append(checkbox, element(document, "span", "", "Don’t warn me again"));
  const cancel = element(document, "button", "", "Cancel"), proceed = element(document, "button", "recording-continue", "Continue editing");
  cancel.type = proceed.type = "button";
  if (preference?.personal) controls.append(label);
  controls.append(cancel, proceed);
  root.append(title, summary, detail, controls);
  let item, committing = false;
  cancel.addEventListener("click", () => { if (!committing) void edits.cancelRecording(); });
  proceed.addEventListener("click", async () => {
    if (item?.phase !== "held" || committing) return;
    const chosen = item, disable = checkbox.checked;
    committing = true;
    try {
      const result = await edits.continueRecording(chosen.id, chosen.version);
      if (result?.ok && disable) preference?.set(false);
    } finally { committing = false; }
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!committing) void edits.cancelRecording(); }
  });
  return {
    root, checkbox,
    update(next, width, measure) {
      item = next;
      const copy = confirmationCopy(next.preview?.touched ?? next.lastTouched ?? []);
      const heading = next.phase === "invalid" ? "Edit not applied" : copy.title;
      if (title.textContent !== heading) title.textContent = heading;
      const full = editSummary(next.draft);
      summary.textContent = editSummary(next.draft, width, measure);
      summary.setAttribute("title", full);
      detail.textContent = next.phase === "invalid" ? next.message : copy.detail;
      proceed.setAttribute("aria-disabled", String(next.phase !== "held"));
    },
  };
}

export function mountRecordingEditView({ document, root, edits, read, saved, preference, carry, onResize, onRedrawSettled }) {
  const view = document.defaultView;
  let panel, panelId, layers = [], frame, disposed = false;
  const kept = carry?.(() => ({ id: panelId, checked: panel?.checkbox.checked, marker: document.activeElement?.getAttribute?.("data-recording-marker"),
    focus: panel?.root.contains(document.activeElement) ? [...panel.root.querySelectorAll("input,button")].indexOf(document.activeElement) : -1 }));
  const current = () => edits?.state?.() ?? { document: saved.head.document, revision: saved.head.revision, digest: saved.head.digest, settled: true };
  const findProse = rowId => root.querySelector('[data-prose="' + CSS.escape(rowId) + '"]');
  function layerFor(prose) {
    const cell = prose.parentElement;
    let found = layers.find(item => item.cell === cell);
    if (found) { found.used = true; return found; }
    const node = element(document, "div", "recording-marks");
    const prior = cell.style.position;
    if (view.getComputedStyle(cell).position === "static") cell.style.position = "relative";
    cell.append(node);
    found = { cell, node, prior, position: cell.style.position, markers: new Map(), rectangles: [], used: true };
    layers.push(found);
    return found;
  }
  function clear() {
    for (const { cell, node, prior, position } of layers) {
      node.remove();
      if (cell.style.position === position) cell.style.position = prior;
    }
    layers = [];
  }
  function paint(sentence, row, hold, tint = false) {
    const prose = findProse(row.id);
    if (!prose) return;
    const draft = hold?.draft.rowId === row.id && !hold.draft.command ? hold.draft : null;
    if (prose.textContent !== (draft?.after ?? row.text)) return;
    const spans = sentenceSpans(row, sentence).map(span => draft ? draftSpan(span, draft.before, draft.after) : span);
    const boxes = spans.flatMap(([start,end]) => {
      const found = proseRange(document, prose, start, end);
      return found ? lineBoxes(found.range) : [];
    });
    if (!boxes.length) return;
    const layer = layerFor(prose), { cell, node } = layer, origin = cell.getBoundingClientRect(), zoom = cssZoom(cell, origin);
    if (!Number.isFinite(zoom) || zoom <= 0) return;
    const x = at => (at - origin.left) / zoom - cell.clientLeft;
    const y = at => (at - origin.top) / zoom - cell.clientTop;
    const margin = x(prose.getBoundingClientRect().left) - 8;
    function rect(className, left, top, width, height) {
      const mark = element(document, "span", className);
      mark.setAttribute("aria-hidden", "true");
      Object.assign(mark.style, { left: left+"px", top: top+"px", width: width+"px", height: height+"px" });
      layer.rectangles.push(mark); node.append(mark);
    }
    const lines = new Set();
    for (const box of boxes) {
      const top = y(box.top), bottom = y(box.bottom);
      if (!tint && !lines.has(top)) {
        rect("recording-green-line", margin, top, 2, bottom-top); lines.add(top);
      }
      if (tint) rect("recording-held-tint", x(box.left), top, x(box.right)-x(box.left), bottom-top);
      else if (sentence.state === "changed") rect("recording-amber-line", x(box.left), bottom-1, x(box.right)-x(box.left), 2);
    }
    if (tint || sentence.state !== "changed") return;
    const key = row.id + ":" + sentence.startTokenId;
    let entry = layer.markers.get(key);
    if (!entry) {
      const marker = element(document, "button", "recording-marker", "●");
      marker.type = "button";
      marker.setAttribute("data-recording-marker", key);
      const tip = element(document, "span", "recording-marker-tip");
      tip.setAttribute("aria-hidden", "true");
      marker.append(tip);
      entry = { marker, tip };
      marker.addEventListener("click", () => {
        // Phase 4 owns the comparison/restore surface. This event carries the
        // displayed identity, not a write command or an authority to restore.
        marker.dispatchEvent(new view.CustomEvent("vera-recording-compare", { bubbles: true, detail: entry.sentence }));
      });
      layer.markers.set(key, entry);
      node.append(marker);
    }
    entry.sentence = sentence; entry.used = true;
    const { marker, tip } = entry, copy = markerCopy(sentence);
    marker.setAttribute("aria-label", "Rewritten sentence. " + copy);
    tip.textContent = copy;
    const first = boxes[0], top = y(first.top) + (y(first.bottom)-y(first.top)-24)/2;
    // Two rewritten sentences can start on the same line. Give each its
    // own pointer target rather than stacking two identical buttons.
    const adjacent = [...layer.markers.values()].filter(other => other !== entry && other.used && Math.abs(other.top - top) < 12).length;
    entry.top = top;
    marker.style.left = margin - 25 - adjacent * 24 + "px"; marker.style.top = top + "px";
    const scroller = document.getElementById("next-page-scroller");
    marker.classList.toggle("recording-tip-below", first.top - (scroller?.getBoundingClientRect().top ?? 0) < 85);
  }
  function draw() {
    if (disposed) return;
    const state = current(), hold = state.recordingHold;
    if (!state.document?.activeDraft) return;
    const activeMarker = document.activeElement?.getAttribute?.("data-recording-marker") ?? kept?.marker;
    if (kept) kept.marker = null;
    for (const layer of layers) {
      layer.used = false;
      for (const rect of layer.rectangles) rect.remove();
      layer.rectangles = [];
      for (const entry of layer.markers.values()) entry.used = false;
    }
    const rows = new Map(state.document.activeDraft.blocks.map(row => [row.id, row]));
    for (const sentence of read.sentencesFor(state)) {
      const row = rows.get(sentence.rowId);
      if (row && ["recorded","changed"].includes(sentence.state) && sentence.readings?.length) paint(sentence, row, hold);
    }
    if (hold && hold.phase !== "invalid") {
      for (const { sentence } of hold.preview?.touched ?? hold.lastTouched ?? []) {
        const row = rows.get(sentence.rowId);
        if (row) paint(sentence, row, hold, true);
      }
    }
    for (const layer of layers) {
      for (const [key, entry] of layer.markers) {
        if (!entry.used) { entry.marker.remove(); layer.markers.delete(key); }
      }
      if (!layer.used) {
        layer.node.remove();
        if (layer.cell.style.position === layer.position) layer.cell.style.position = layer.prior;
      }
    }
    layers = layers.filter(layer => layer.used);
    if (activeMarker && document.activeElement?.getAttribute?.("data-recording-marker") !== activeMarker) root.querySelector('[data-recording-marker="' + CSS.escape(activeMarker) + '"]')?.focus({ preventScroll: true });
    const cell = hold && findProse(hold.draft.rowId)?.parentElement;
    if (!cell) { panel?.root.remove(); panel = null; panelId = null; return; }
    if (!panel || panelId !== hold.id) {
      panel?.root.remove();
      panel = createConfirmation(document, edits, preference);
      panelId = hold.id;
      cell.append(panel.root);
      if (kept?.id === hold.id) {
        panel.checkbox.checked = !!kept.checked;
        if (kept.focus >= 0) panel.root.querySelectorAll("input,button")[kept.focus]?.focus({ preventScroll: true });
        kept.id = null;
      }
    }
    const width = panel.root.clientWidth - 24;
    const canvas = document.createElement("canvas").getContext("2d");
    if (canvas) canvas.font = view.getComputedStyle(panel.root).font;
    panel.update(hold, width > 0 && canvas ? width : Infinity, text => canvas?.measureText(text).width ?? text.length);
  }
  function schedule() {
    if (disposed || frame !== undefined) return;
    frame = view.requestAnimationFrame(() => { frame = undefined; draw(); });
  }
  const offRead = read.subscribe(schedule), offEdit = edits?.subscribe?.(schedule);
  const sizes = new view.ResizeObserver(schedule);
  sizes.observe(root);
  onResize?.(schedule); onRedrawSettled?.(draw);
  document.fonts?.ready.then(schedule);
  draw();
  return () => { disposed = true; if (frame !== undefined) view.cancelAnimationFrame(frame); offRead(); offEdit?.(); sizes.disconnect(); panel?.root.remove(); clear(); };
}
