// DF-56 (#1163): the Sorting list's summary of the saved script, as S03 r29
// (carried in r36) draws it: section bars, then one line per row with its
// opening and ending, bold on-camera words, and its first and last visuals.
// Read-only and pure: nothing here comes from the design's sample data.
import { narrationRuns } from "./narration-data.js";
import { isFootage, z32Kind } from "./z20-card-order.js";
import { z32CardData } from "./z32-card-model.js";
import { plainResearchCard } from "../plain-research-card.js";

const text = value => typeof value === "string" && value.trim() ? value.trim() : null;
const rowTypes = new Set(["narration", "direction", "visual_only"]);
export const rowCount = n => n === 1 ? "1 row" : n + " rows";

// r36 srtWords: whitespace words; a word is bold when it is spoken on camera.
function rowWords(block) {
  if (block.type === "visual_only") {
    const pin = block.researchClip;
    const transcript = isFootage(block.payload, pin) ? text(pin?.englishText) ?? text(pin?.loggedSelection?.text) : null;
    return transcript ? { kind: "clip", words: transcript.split(/\s+/u).map(t => ({ t, b: false })) } :
      { kind: "visual-only", words: [] };
  }
  const source = typeof block.text === "string" ? block.text : "";
  if (!source.trim()) return { kind: "visual-only", words: [] };
  const camera = [];
  let offset = 0;
  for (const run of narrationRuns(block)) {
    if (run.kind === "on-camera") camera.push([offset, offset + run.text.length]);
    offset += run.text.length;
  }
  const words = [...source.matchAll(/\S+/gu)].map(match => {
    const start = match.index, end = start + match[0].length;
    const direction = /^\[.*\]$/u.test(match[0]);
    return { t: match[0], b: !direction && camera.some(([from, to]) => from < end && to > start) };
  });
  return { kind: "words", words };
}

export function beatName(payload, pin) {
  if (payload?.kind === "on_camera") return "On camera";
  if (isFootage(payload, pin)) return text(payload.displayName) ?? plainResearchCard(pin)?.title ?? text(pin?.video?.title) ?? "Footage";
  return z32CardData(payload, pin)?.detail ?? text(payload?.displayName) ?? "Visual";
}

function beat(rowId, payload, pin) {
  if (payload?.kind === "on_camera") return { kind: "on-camera", name: "On camera" };
  const plain = plainResearchCard(pin);
  return { kind: "picture", rowId, payloadId: payload?.payloadId, payload, name: beatName(payload, pin),
    ...(plain ? { plain } : {}),
    undefinedVisual: z32Kind(payload, pin) === "undefined" };
}

// r36 srtBeats: the visual seen over each stretch of words, in order. A return
// shows its parent again. A visual-only row lists its visuals.
function rowBeats(block) {
  if (block.type === "visual_only") {
    return [block, ...(block.additionalVisuals ?? [])].filter(item => item?.payload)
      .map(item => beat(block.id, item.payload, item.researchClip ?? item.payload?.researchClip));
  }
  const slots = block.primaryVisualSequence?.slots ?? [];
  const byId = new Map(slots.map(slot => [slot.id, slot]));
  return slots.flatMap(slot => {
    const shown = slot.kind === "return" ? byId.get(slot.parentSlotId) : slot.kind === "content" ? slot : null;
    return shown?.payload ? [beat(block.id, shown.payload, shown.payload.researchClip)] : [];
  });
}

const key = words => words.slice(0, 5).join(" ") + "|" + words.slice(-5).join(" ");
// r36 srtDistinct: rows longer than ten words that share their first and last
// five words with another row show where they first differ, five words long.
export function distinctPhrase(words, others) {
  if (words.length <= 10) return "";
  let shared = -1;
  for (const other of others) {
    if (key(other) !== key(words)) continue;
    let i = 0;
    while (i < words.length && i < other.length && other[i] === words[i]) i++;
    if (i > shared) shared = i;
  }
  if (shared < 0 || shared >= words.length) return "";
  return words.slice(shared, shared + 5).join(" ").replace(/[.,;:!?]+$/u, "");
}

// Full inspection comes from the same trial block as the summary, preserving
// whitespace, camera coverage and all visual beats rather than an excerpt.
export function rowSummaryDetail(block, row) {
  if (!block || block.id !== row.id) return null;
  if (row.kind === "clip") {
    const transcript = text(block.researchClip?.englishText) ?? text(block.researchClip?.loggedSelection?.text);
    return { runs: [{ kind: "narration", text: transcript ?? "" }], beats: row.beats };
  }
  const runs = typeof block.text === "string" && block.text.length
    ? narrationRuns(block) : [];
  return { runs, beats: row.beats };
}

// r36 srtShort: the name Sorting gives a row in labels.
export function rowName(row) {
  const plain = row.beats[0]?.plain;
  if (row.kind === "visual-only" && plain) return [row.beats[0].name, plain.range, plain.words].filter(Boolean).join(" · ");
  if (row.kind === "visual-only") return "Visual only · " + (row.beats[0]?.name ?? "no visual");
  const w = row.words.map(word => word.t);
  const core = w.length <= 10 ? w.join(" ") : w.slice(0, 5).join(" ") + " … " + w.slice(-5).join(" ");
  return (row.kind === "clip" ? "Footage · “" + core + "”" : core) + (row.later ? " · later “" + row.later + "”" : "");
}

export function sortingView(document) {
  const blocks = document?.activeDraft?.blocks ?? [];
  const sections = [];
  let current = null;
  const rows = [];
  for (const block of blocks) {
    if (block?.type === "section") {
      current = { id: block.id, title: text(block.title) ?? "Untitled section", rows: [] };
      sections.push(current);
    } else if (rowTypes.has(block?.type)) {
      if (!current) {
        current = { id: null, title: null, rows: [] };
        sections.push(current);
      }
      const row = { id: block.id, ...rowWords(block), beats: rowBeats(block) };
      current.rows.push(row);
      rows.push(row);
    }
  }
  // Stashed rows count as other rows, as r36 counts its Stash entries.
  const stashed = (document?.stash ?? []).flatMap(bundle => bundle?.rows ?? [])
    .filter(row => typeof row?.text === "string" && row.text.trim()).map(row => row.text.trim().split(/\s+/u));
  for (const row of rows) {
    if (row.kind === "visual-only") continue;
    const own = row.words.map(word => word.t);
    const others = rows.filter(other => other !== row && other.kind !== "visual-only").map(other => other.words.map(word => word.t));
    row.later = distinctPhrase(own, [...others, ...stashed]);
  }
  for (const section of sections) section.countLabel = section.rows.length ? rowCount(section.rows.length) : "Empty";
  return { sections };
}

const F0 = "400 13px", F1 = "600 13px";
// Every face the excerpt measures. The page loads them all before it measures,
// so canvas text never falls back to another font's widths.
export const measuredFonts = [F0, F1, "600 10.5px", "700 14px", "500 11px", "italic 500 12px"];
const spaced = words => words.map((word, i) => ({ t: word.t + (i < words.length - 1 ? " " : ""), b: word.b, n: !word.b }));
// r36 srtVals excerpt: the whole row if it fits the text column, otherwise an
// opening and an ending (at most 42% of the room) around the orange omission.
// `measure(text, font)` is the page's own text measurement.
export function rowExcerpt(row, { width, measure, reserve = 0 }) {
  let w = row.words;
  if (!w.length) return { vo: true };
  if (row.kind === "clip") w = w.map((y, i) => ({ t: (i === 0 ? "“" : "") + y.t + (i === w.length - 1 ? "”" : ""), b: false }));
  const avail = width - (row.kind === "clip" ? measure("FOOTAGE", "600 10.5px") + 4.5 + 14 + 8 : 0) - 6 - reserve;
  const sp = measure(" ", F0), ww = w.map(y => measure(y.t, y.b ? F1 : F0));
  if (ww.reduce((a, b) => a + b, 0) + sp * (w.length - 1) <= avail) return { once: spaced(w) };
  const room = avail - measure("…", "700 14px") - 12;
  let ne = 0, ew = 0, no = 0, ow = 0;
  while (ne < w.length && ew + ww[w.length - 1 - ne] + (ne ? sp : 0) <= room * 0.42) { ew += ww[w.length - 1 - ne] + (ne ? sp : 0); ne++; }
  if (!ne) { ne = 1; ew = ww[w.length - 1]; }
  while (no < w.length - ne && ow + ww[no] + (no ? sp : 0) <= room - ew) { ow += ww[no] + (no ? sp : 0); no++; }
  return { open: spaced(w.slice(0, no)), close: spaced(w.slice(w.length - ne)) };
}

// The room r36 keeps for the "later" chip beside the excerpt.
export const laterReserve = (later, measure) =>
  later ? measure("later", "500 11px") + measure("“" + later + "”", "italic 500 12px") + 5 + 16 + 10 : 0;

// r36 thumbs: one visual alone sits in the last column; more show the first,
// the count of hidden ones, and the last.
export function sortTiles(beats) {
  if (!beats.length) return [];
  if (beats.length === 1) return [{ which: "Only", column: 3, beat: beats[0] }];
  const hidden = beats.length - 2;
  return [{ which: "First", column: 1, beat: beats[0] },
    ...(hidden ? [{ which: null, column: 2, more: hidden }] : []),
    { which: "Last", column: 3, beat: beats[beats.length - 1] }];
}
