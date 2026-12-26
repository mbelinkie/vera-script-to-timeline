import { z20Blocks } from "./z20-model.js";

// Saved audio cues beside the script (S03 r29, carried by r36), read only from the
// saved document's rowAudioSpans. A cue's own pins (timelineIn/timelineOut)
// decide where its bracket starts and ends; without a row or word pin the saved
// startRowId/endRowId row edges do. Nothing is inferred from names or positions.

const nonempty = value => typeof value === "string" && value.trim().length > 0;
const spoken = row => (row?.type === "narration" && !row.plainDirection && Array.isArray(row.tokens)
  ? row.tokens.filter(token => token && token.spoken !== false) : []);

// A pin becomes [row index, spoken-token boundary]; null when it is not a current saved point.
function boundary(point, rows, byId, fallbackRow, start) {
  if (!point || point.kind === "frame") {
    const index = byId.get(fallbackRow);
    return index === undefined ? null : [index, start ? 0 : spoken(rows[index]).length];
  }
  if (point.kind === "row_edge") {
    const index = byId.get(point.blockId);
    if (index === undefined || !["start", "end"].includes(point.edge)) return null;
    return [index, point.edge === "start" ? 0 : spoken(rows[index]).length];
  }
  if (point.kind !== "word") return null;
  const anchor = point.anchor ?? {};
  const index = byId.get(anchor.blockId);
  if (index === undefined || !["before", "after"].includes(anchor.affinity)) return null;
  const words = spoken(rows[index]);
  const matches = words.filter(token => token.id === anchor.tokenId);
  if (matches.length !== 1 || matches[0].value !== anchor.quotedWord) return null;
  return [index, words.indexOf(matches[0]) + (anchor.affinity === "after" ? 1 : 0)];
}

export const isSavedAudioRole = role => ["music", "effects", "ambience", "dialogue"].includes(role ?? "music");

export function savedMusicBrackets(document) {
  const spans = document?.rowAudioSpans;
  if (!Array.isArray(spans) || !spans.length) return [];
  const blocks = new Map((document.activeDraft?.blocks ?? []).map(block => [block?.id, block]));
  const rows = z20Blocks(document).filter(block => block.kind === "row").map(row => blocks.get(row.id));
  const byId = new Map(rows.map((row, index) => [row.id, index]));
  const counts = new Map();
  for (const cue of spans) if (nonempty(cue?.id)) counts.set(cue.id, (counts.get(cue.id) ?? 0) + 1);
  return spans.flatMap(cue => {
    if (!nonempty(cue?.id) || counts.get(cue.id) !== 1 || !isSavedAudioRole(cue.role)) return [];
    if (!byId.has(cue.startRowId) || !byId.has(cue.endRowId)) return [];
    const from = boundary(cue.timing?.timelineIn, rows, byId, cue.startRowId, true);
    const to = boundary(cue.timing?.timelineOut, rows, byId, cue.endRowId, false);
    if (!from || !to || from[0] > to[0] || (from[0] === to[0] && from[1] >= to[1] && spoken(rows[from[0]]).length)) return [];
    const covered = rows.slice(from[0], to[0] + 1);
    const words = covered.reduce((sum, row, i) => {
      const count = spoken(row).length;
      return sum + (i === covered.length - 1 ? to[1] : count) - (i === 0 ? from[1] : 0);
    }, 0);
    const title = cue.source?.researchSelection?.title;
    return [{
      id: cue.id,
      title: nonempty(title) ? title : (cue.role ?? "music") === "music" ? "Saved music cue" : "Saved audio cue",
      rows: covered.map(row => row.id),
      // Caps sit before the first covered word and after the last one, as r36 draws them.
      startToken: spoken(rows[from[0]])[from[1]]?.id ?? null,
      endToken: to[1] > 0 ? spoken(rows[to[0]])[to[1] - 1]?.id ?? null : null,
      words,
    }];
  });
}

// r36 bedSecs: without a fixed playback length the face shows "~" and 0.38 s per covered word.
export const bedDuration = words => "~" + (Math.max(0, words) * 0.38).toFixed(1) + "s";

// r36 bedMeasure, from live boxes (getBoundingClientRect, CSS px): the first row's
// spine starts 2 px above the start cap, later rows bridge the gap to the previous
// cell, and the last row ends 1 px below the end cap. Without caps: the cell edges.
// Boxes are in screen pixels; `scale` is the script zoom. Returns CSS pixels.
export function spineGeometry(cells, startCap, endCap, scale = 1) {
  return cells.map((cell, i) => {
    const top = i === 0 ? (startCap ? Math.round((startCap.top - cell.top) / scale) - 2 : 0)
      : -Math.round((cell.top - cells[i - 1].bottom) / scale) - 1;
    const endY = i === cells.length - 1 && endCap ? Math.round((endCap.bottom - cell.top) / scale) + 1 : null;
    return { top, endY };
  });
}

// r36 r24RowLabel / r24FirstLast: a row named by its first three and last five words
// (stage directions left out); a wordless row keeps the row frame's name.
export function rowLabel(text, fallback) {
  const words = String(text ?? "").replace(/\[[^\]]*\]/gu, " ").split(/\s+/u).filter(Boolean);
  if (!words.length) return fallback;
  return words.length <= 8 ? words.join(" ")
    : words.slice(0, 3).join(" ").replace(/[,;:.]+$/u, "") + "… " + words.slice(-5).join(" ");
}
