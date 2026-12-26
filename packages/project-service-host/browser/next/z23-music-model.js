import { z20Blocks } from "./z20-model.js";

// Saved audio cues beside the script (S03 r29, carried by r36), read only from the
// saved document's rowAudioSpans. A cue's own pins (timelineIn/timelineOut)
// decide where its bracket starts and ends; without a row or word pin the saved
// startRowId/endRowId row edges do. Nothing is inferred from names or positions.
// Every saved sound is drawn the same way, whatever its label says (#1194).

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

export function savedMusicBrackets(document) {
  const spans = document?.rowAudioSpans;
  if (!Array.isArray(spans) || !spans.length) return [];
  const blocks = new Map((document.activeDraft?.blocks ?? []).map(block => [block?.id, block]));
  const rows = z20Blocks(document).filter(block => block.kind === "row").map(row => blocks.get(row.id));
  const byId = new Map(rows.map((row, index) => [row.id, index]));
  const counts = new Map();
  for (const cue of spans) if (nonempty(cue?.id)) counts.set(cue.id, (counts.get(cue.id) ?? 0) + 1);
  return spans.flatMap(cue => {
    if (!nonempty(cue?.id) || counts.get(cue.id) !== 1) return [];
    if (!byId.has(cue.startRowId) || !byId.has(cue.endRowId)) return [];
    const pinnedStart = boundary(cue.timing?.timelineIn, rows, byId, cue.startRowId, true);
    const ends = calculatedEnd(cue, rows, pinnedStart);
    const to = ends ?? boundary(cue.timing?.timelineOut, rows, byId, cue.endRowId, false);
    const starts = calculatedStart(cue, rows, to);
    const from = starts ?? pinnedStart;
    if (!from || !to || from[0] > to[0] || (from[0] === to[0] && from[1] >= to[1] && spoken(rows[from[0]]).length)) return [];
    const covered = rows.slice(from[0], to[0] + 1);
    const words = covered.reduce((sum, row, i) => {
      const count = spoken(row).length;
      return sum + (i === covered.length - 1 ? to[1] : count) - (i === 0 ? from[1] : 0);
    }, 0);
    return [{
      id: cue.id,
      title: soundTitle(cue),
      rows: covered.map(row => row.id),
      // Caps sit before the first covered word and after the last one, as r36 draws them.
      startToken: spoken(rows[from[0]])[from[1]]?.id ?? null,
      endToken: to[1] > 0 ? spoken(rows[to[0]])[to[1] - 1]?.id ?? null : null,
      words,
      ...(ends ? { calculatedEnd: true } : {}),
      ...(starts ? { calculatedStart: true } : {}),
    }];
  });
}

// The browser has no measured timing, so overlaps are estimated: 0.38 s per spoken
// word (r36 bedSecs), a wordless row's own hold, and source frames at 24 fps. The
// compiler places sounds from exact frames (assignSoundLanes) and has the last word.
const WORD_SECONDS = 0.38, FRAME_SECONDS = 1 / 24, SOUND_TRACKS = 4;

export const soundTitle = cue => [cue.source?.researchSelection?.title, cue.source?.researchClipAudio?.snapshot?.video?.title]
  .find(nonempty) ?? "Saved sound";

const rowSeconds = row => row.type === "visual_only"
  ? (row.visualOnlyTiming?.durationOverrideMs ?? 4000) / 1000 : spoken(row).length * WORD_SECONDS;

// A sound pinned at its start with a fixed length ends where its length runs out.
function calculatedEnd(cue, rows, from) {
  const { sourceInFrame, sourceOutFrame, timelineIn, timelineOut } = cue.timing ?? {};
  if (!from || !timelineIn || timelineOut || !(sourceOutFrame > (sourceInFrame ?? 0))) return null;
  let left = (sourceOutFrame - (sourceInFrame ?? 0)) * FRAME_SECONDS, [index, word] = from;
  for (; index < rows.length; index++, word = 0) {
    const room = rowSeconds(rows[index]) - word * WORD_SECONDS;
    if (left <= room || index === rows.length - 1) {
      const count = spoken(rows[index]).length;
      return [index, Math.min(count, word + Math.max(1, Math.ceil(left / WORD_SECONDS)))];
    }
    left -= room;
  }
  return null;
}

// A sound pinned at its end with a fixed length starts that much earlier.
function calculatedStart(cue, rows, to) {
  const { sourceInFrame, sourceOutFrame, timelineIn, timelineOut } = cue.timing ?? {};
  if (!to || !timelineOut || timelineIn || sourceInFrame === undefined || !(sourceOutFrame > sourceInFrame)) return null;
  let left = (sourceOutFrame - sourceInFrame) * FRAME_SECONDS;
  for (let index = to[0], word = to[1]; index >= 0; index--, word = spoken(rows[index] ?? {}).length) {
    const room = index === to[0] && spoken(rows[index]).length ? word * WORD_SECONDS : rowSeconds(rows[index]);
    if (left <= room || index === 0) return [index, Math.max(0, word - Math.max(1, Math.ceil(left / WORD_SECONDS)))];
    left -= room;
  }
  return null;
}

function sourceSeconds(cue) {
  const { researchSelection: file, researchClipAudio: clip } = cue.source ?? {};
  const seconds = file ? (file.endMs - file.startMs) / 1000 : clip ? (clip.endSample - clip.firstSample) / 48000 : Infinity;
  return seconds > 0 ? seconds : Infinity;
}

// Estimated [start, end) seconds of every sound that still has current pins, in start order.
export function estimatedSounds(document) {
  const beds = savedMusicBrackets(document);
  if (!beds.length) return [];
  const blocks = new Map((document.activeDraft?.blocks ?? []).map(block => [block?.id, block]));
  const starts = new Map();
  let clock = 0;
  for (const { id, kind } of z20Blocks(document)) if (kind === "row") {
    starts.set(id, clock);
    clock += rowSeconds(blocks.get(id));
  }
  const at = (rowId, tokenId, after) => {
    const row = blocks.get(rowId), index = tokenId ? spoken(row).findIndex(token => token.id === tokenId) : -1;
    return starts.get(rowId) + (index < 0 ? (after ? rowSeconds(row) : 0) : (index + (after ? 1 : 0)) * WORD_SECONDS);
  };
  const cues = new Map(document.rowAudioSpans.map(cue => [cue.id, cue]));
  return beds.map(bed => {
    const cue = cues.get(bed.id), { sourceInFrame, sourceOutFrame } = cue.timing ?? {};
    let start = at(bed.rows[0], bed.startToken, false), end = at(bed.rows.at(-1), bed.endToken, true);
    // A short source stops early, or starts late when only its end is pinned.
    if (sourceInFrame === undefined && sourceOutFrame !== undefined) start = Math.max(start, end - sourceOutFrame * FRAME_SECONDS);
    else end = Math.min(end, start + Math.max(0, sourceSeconds(cue) - (sourceInFrame ?? 0) * FRAME_SECONDS));
    return { id: bed.id, title: bed.title, rowId: bed.rows[0], start, end };
  }).sort((a, b) => a.start - b.start);
}

// S17 r11 rail lanes: in start order, the first rail that is free again.
export function soundRails(document) {
  const ends = [], rails = new Map();
  for (const { id, start, end } of estimatedSounds(document)) {
    let rail = ends.findIndex(busy => busy <= start);
    if (rail < 0) rail = ends.length;
    ends[rail] = end;
    rails.set(id, rail);
  }
  return rails;
}

// Moments where more sounds play at once than a build has tracks for.
export function soundCrowds(document) {
  const crowds = [];
  let playing = [];
  for (const sound of estimatedSounds(document)) {
    playing = [...playing.filter(({ end }) => end > sound.start), sound];
    if (playing.length > SOUND_TRACKS) crowds.push({ rowId: sound.rowId, titles: playing.map(({ title }) => title) });
  }
  return crowds;
}

export const soundCrowdMessage = ({ titles }) =>
  `About ${titles.length} sounds play at once here: ${titles.join(", ")}. VERA can build ${SOUND_TRACKS} at a time. Move, trim or remove one before you build.`;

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
