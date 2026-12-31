import { condition, markUnavailable } from "./unavailable-control.js";
import { wordElement } from "./narration-region.js";
import { z20Blocks } from "./z20-model.js";
import { bedDuration, rowLabel, savedMusicBrackets, soundCrowdMessage, soundCrowds, soundRails, spineGeometry } from "./z23-music-model.js";
import * as spineTemplate from "./z23-spine.generated.js";
import * as tickStart from "./z23-tick-start.generated.js";
import * as tickEnd from "./z23-tick-end.generated.js";
import * as faceTemplate from "./z23-face.generated.js";
import * as capStart from "./z23-cap-start.generated.js";
import * as capEnd from "./z23-cap-end.generated.js";
import { cssZoom } from "./css-zoom.js";

// r36 bedPass: each covered row's left cell holds the bed's spine (and the start
// and end ticks), the first row holds its face, and caps sit at the first and last
// covered words. Read-only: nothing here edits, plays or opens the bed.
// S17 r11 puts rail n at `right: 2 + n * 12` px (#1194). The first rail keeps r36's own place.
const HIT = 5, RAIL = 2, LANE = 12;
const quoted = text => "“" + text + "”";

// r36 bedPass `where`: a word in its row's label, or a wordless row's start or end.
function where(row, word, edge) {
  return word ? quoted(word) + " in " + quoted(rowLabel(row.text, row.name)) : "the " + edge + " of " + quoted(row.name);
}

// The glyph is display chrome, not narration text: it is drawn by CSS from
// data-z23-glyph, so the prose keeps exactly its saved textContent.
function cap(document, template, size, bed, edge, label) {
  const lifted = template.instantiate(document, size, {
    "0:data-cap": "1", "0:data-bed-cap": bed.id + "-" + edge, "0:id": "z23-bed-" + bed.id + "-" + edge, "0:aria-label": label,
  }, { shallow: true });
  const node = document.createElement("span");
  for (const attr of lifted.attributes) if (attr.name !== "type") node.setAttribute(attr.name, attr.value);
  node.dataset.z23Cap = edge;
  node.dataset.z23Bed = bed.id;
  node.dataset.z23Glyph = edge === "s" ? "⌈♪⁠" : "⁠♪⌋";
  return node;
}

/** `own`: brackets a caller draws itself (#2558), in the first lane clear of the saved sounds and with no face. */
export function mountMusicBrackets(root, saved, size, editable = false, own = null) {
  const document = root.ownerDocument;
  const view = document.defaultView;
  const savedDocument = saved.head.document;
  const beds = own ?? savedMusicBrackets(savedDocument);
  const texts = new Map((savedDocument.activeDraft?.blocks ?? []).map(row => [row?.id, row?.text]));
  const names = new Map(z20Blocks(savedDocument).map(block => [block.id, { name: block.name, text: texts.get(block.id) }]));
  const tokens = new Map((savedDocument.activeDraft?.blocks ?? []).flatMap(row =>
    (row?.tokens ?? []).map(token => [token.id, token.value])));
  const owned = [], placed = [], undo = [];
  const dispose = () => {
    observer?.disconnect();
    while (owned.length) owned.pop().remove();
    while (undo.length) undo.pop()();
    placed.length = 0;
  };
  let observer = null;
  const leftOf = id => {
    const band = [...root.children].find(node => node.getAttribute("data-z20-block") === id);
    const left = band && [...band.children].filter(cell => cell.getAttribute("data-z20-mount") === "left");
    if (!left || left.length !== 1 || left[0].getAttribute("data-leftcell") !== id) throw new Error("Z23 missing row cell: " + id);
    return left[0];
  };
  // r36 order in the left cell: comment marks, every bed's spines, the faces, then the prose.
  const place = (left, node) => {
    const prose = [...left.children].find(child => child.hasAttribute("data-prose"));
    if (prose) prose.before(node); else left.append(node);
    owned.push(node);
    return node;
  };
  const word = (rowId, tokenId) => {
    const prose = [...leftOf(rowId).children].find(child => child.getAttribute("data-prose") === rowId);
    const found = wordElement(prose, tokenId, undo);
    if (!found) throw new Error("Z23 missing saved word: " + tokenId);
    // Keep annotation wrappers and caps (Z22) next to their own word; the bed's caps go outside them.
    return found.parentElement?.hasAttribute("data-z22-highlight") ? found.parentElement : found;
  };
  try {
    const rails = soundRails(savedDocument);
    if (own) {
      const others = savedMusicBrackets(savedDocument);
      for (const bed of own) rails.set(bed.id, 1 + Math.max(-1, ...others.filter(other =>
        other.rows.some(row => bed.rows.includes(row))).map(other => rails.get(other.id) ?? 0)));
    }
    for (const bed of beds) {
      const lane = rails.get(bed.id) ?? 0;
      const parts = bed.rows.map((rowId, i) => {
        const left = leftOf(rowId);
        const spine = place(left, spineTemplate.instantiate(document, size, { "0:data-bed-spine": bed.id }));
        const start = i === 0 && !bed.calculatedStart ? place(left, tickStart.instantiate(document, size, { "0:data-bed-tick": "start" })) : null;
        const end = i === bed.rows.length - 1 && bed.endToken && !bed.calculatedEnd
          ? place(left, tickEnd.instantiate(document, size, { "0:data-bed-tick": "end" })) : null;
        for (const node of [spine, start, end]) if (node) { node.dataset.z23Bed = bed.id; node.dataset.z23Row = rowId; }
        spine.dataset.z23Part = "spine";
        if (bed.calculatedEnd && i === bed.rows.length - 1) spine.dataset.z23Calculated = "";
        if (bed.calculatedStart && i === 0) spine.dataset.z23Calculated = "start";
        if (start) start.dataset.z23Part = "tick-start";
        if (end) end.dataset.z23Part = "tick-end";
        return { left, lane, spine, start, end };
      });
      const first = bed.rows[0], last = bed.rows.at(-1);
      const from = where(names.get(first), tokens.get(bed.startToken), "start");
      const to = where(names.get(last), tokens.get(bed.endToken), "end");
      let startCap = null, endCap = null;
      if (bed.startToken) {
        let anchor = word(first, bed.startToken);
        while (anchor.previousElementSibling?.dataset.z22Cap === "start") anchor = anchor.previousElementSibling;
        startCap = cap(document, capStart, size, bed, "s", "Audio bed " + bed.title + ", starts on " + from + ".");
        if (bed.calculatedStart) startCap.dataset.z23Calculated = "start";
        anchor.before(startCap);
        owned.push(startCap);
      }
      if (bed.endToken) {
        let anchor = word(last, bed.endToken);
        while (anchor.nextElementSibling?.dataset.z22Cap === "end") anchor = anchor.nextElementSibling;
        endCap = cap(document, capEnd, size, bed, "e", "Audio bed " + bed.title + ", ends on " + to + ".");
        if (bed.calculatedEnd) endCap.dataset.z23Calculated = "";
        anchor.after(endCap);
        owned.push(endCap);
      }
      placed.push({ bed, parts, startCap, endCap, from, to });
    }
    // Faces come after every bed's spines, as in r36.
    if (!own) for (const { bed, from, to } of placed) {
      const face = place(leftOf(bed.rows[0]), faceTemplate.instantiate(document, size, {
        "0:data-bed-face-wrap": bed.id, "0.0:data-bed-face": bed.id,
        "0.0:aria-label": "Audio bed " + bed.title + ", from " + from + " to " + to + ".",
        "0.0.0.0:text": "♪", "0.0.2.0.0:text": bed.title, "0.0.3.0.0:text": bedDuration(bed.words),
      }));
      face.dataset.z23Face = bed.id;
      face.firstElementChild.setAttribute("data-audit-audio-editable", String(editable));
      markUnavailable(face.firstElementChild, "data-z23-unwired", condition("script.audio.bed-face.read-only"));
    }
    if (!own) for (const crowd of soundCrowds(savedDocument)) {
      const note = document.createElement("p");
      note.className = "z23-sound-crowd";
      note.setAttribute("role", "status");
      note.textContent = soundCrowdMessage(crowd);
      place(leftOf(crowd.rowId), note);
    }
  } catch (error) { dispose(); throw error; }

  // Measured again whenever a covered cell or the script changes size (cards, fonts,
  // resize). Spines and ticks are absolutely placed, so writing them never resizes a cell.
  const measure = () => {
    for (const { parts, startCap, endCap } of placed) {
      const rect = node => node.getBoundingClientRect();
      const cells = parts.map(part => rect(part.left));
      // Text small zooms the script: boxes are screen pixels, styles are CSS pixels.
      const scale = cssZoom(parts[0].left, cells[0]) || 1;
      const geometry = spineGeometry(cells, startCap && rect(startCap), endCap && rect(endCap), scale);
      parts.forEach(({ spine, start, end, lane }, i) => {
        const { top, endY } = geometry[i];
        spine.style.removeProperty("right");
        const first = parseFloat(view.getComputedStyle(spine).right);
        for (const node of [spine, start, end]) {
          if (!node) continue;
          node.style.removeProperty("right");
          if (lane) node.style.right = parseFloat(view.getComputedStyle(node).right) - first + RAIL + lane * LANE + "px";
        }
        spine.style.top = top + "px";
        if (endY === null) { spine.style.removeProperty("height"); spine.style.bottom = "0px"; }
        else { spine.style.bottom = "auto"; spine.style.height = Math.max(8, endY - top) + "px"; }
        if (start) start.style.top = top - HIT + "px";
        if (end) end.style.top = endY - 2 - HIT + "px";
      });
    }
  };
  measure();
  if (placed.length && view.ResizeObserver) {
    observer = new view.ResizeObserver(() => { if (owned.length) measure(); });
    observer.observe(root);
    for (const { parts } of placed) for (const { left } of parts) observer.observe(left);
  }
  const ready = (document.fonts?.ready ?? Promise.resolve()).then(() => { if (owned.length) measure(); });
  return {
    ready,
    dispose,
    resize(viewport) {
      for (const node of owned) node.querySelectorAll?.("[data-df-variant]").forEach(child => { child.dataset.dfVariant = viewport; });
      for (const node of owned) if (node.dataset.dfVariant) node.dataset.dfVariant = viewport;
      if (owned.length) measure();
    },
  };
}
