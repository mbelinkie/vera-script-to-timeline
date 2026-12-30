import { rowLabel } from "./z23-music-model.js";
import { isSavedAudioRole } from "./z70-dark-panel-model.js";

const frame = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const ms = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

function endpoint(document, point, fallbackRow, fallbackEdge) {
  if (point?.kind === "frame") {
    const value = frame(point.frame);
    return value === null ? null : "Frame " + value;
  }
  if (point && !["row_edge", "word"].includes(point.kind)) return null;
  const id = point?.kind === "word" ? point.anchor?.blockId : point ? point.blockId : fallbackRow;
  const matches = (document.activeDraft?.blocks ?? []).filter(block => block?.id === id);
  if (matches.length !== 1) return null;
  const row = matches[0];
  if (point?.kind === "word") {
    const anchor = point.anchor;
    if (row.type !== "narration" || row.plainDirection ||
        !["before", "after"].includes(anchor.affinity)) return null;
    const tokens = (row.tokens ?? []).filter(token => token?.id === anchor.tokenId && token.spoken !== false);
    if (tokens.length !== 1 || tokens[0].value !== anchor.quotedWord) return null;
    return (anchor.affinity === "before" ? "Before " : "After ") + "“" + tokens[0].value + "”";
  }
  const edge = point ? point.edge : fallbackEdge;
  if (!["start", "end"].includes(edge)) return null;
  return (edge === "start" ? "Start of " : "End of ") + rowLabel(row.text, row.id);
}

// Only the exact cue selected by Z70 is projected. Source frames are saved
// timeline-rate frames, not seconds. Selection duration is not proof of file availability.
export function savedMusicBody(document, cueId) {
  const spans = document?.rowAudioSpans;
  if (!Array.isArray(spans) || typeof cueId !== "string" || !cueId.trim()) return null;
  const matches = spans.filter(span => span?.id === cueId);
  if (matches.length !== 1) return null;
  const cue = matches[0];
  if (!isSavedAudioRole(cue.role)) return null;
  const timing = cue.timing ?? {}, settings = cue.settings ?? {};
  const selection = cue.source?.researchSelection;
  const startMs = ms(selection?.startMs), endMs = ms(selection?.endMs);
  const start = endpoint(document, timing.timelineIn, cue.startRowId, "start");
  const end = endpoint(document, timing.timelineOut, cue.endRowId, "end");
  const sourceInFrame = frame(timing.sourceInFrame), sourceOutFrame = frame(timing.sourceOutFrame);
  const pins = {
    timelineIn: timing.timelineIn != null && start !== null,
    timelineOut: timing.timelineOut != null && end !== null,
    sourceInFrame: sourceInFrame !== null,
    sourceOutFrame: sourceOutFrame !== null,
  };
  const derived = Object.values(pins).filter(Boolean).length === 3
    ? Object.keys(pins).find(key => timing[key] === undefined) ?? null : null;
  const startLabel = derived === "timelineIn" ? "Calculated" : start;
  const endLabel = derived === "timelineOut" ? "Calculated" : end;
  return {
    id: cue.id,
    startRowId: cue.startRowId ?? null,
    endRowId: cue.endRowId ?? null,
    timelineIn: structuredClone(timing.timelineIn ?? null),
    timelineOut: structuredClone(timing.timelineOut ?? null),
    start: startLabel, end: endLabel, pins, derived,
    range: startLabel !== null && endLabel !== null ? startLabel + " → " + endLabel : null,
    sourceInFrame, sourceOutFrame,
    fixedSourceFrames: sourceInFrame !== null && sourceOutFrame !== null && sourceOutFrame > sourceInFrame
      ? sourceOutFrame - sourceInFrame : null,
    selectionDurationMs: startMs !== null && endMs !== null && endMs > startMs ? endMs - startMs : null,
    fadeInMs: ms(settings.fadeInMs),
    fadeOutMs: ms(settings.fadeOutMs),
    legacyFadeOutFrames: settings.fadeOutMs == null ? frame(settings.fadeOutFrames) : null,
    gainDb: typeof settings.gainDb === "number" && Number.isFinite(settings.gainDb) ? settings.gainDb : null,
    level: settings.level === "low" ? "low" : "full",
  };
}
