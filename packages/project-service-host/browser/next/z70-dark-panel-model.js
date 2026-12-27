import { soundTitle } from "./z23-music-model.js";

// Internal routing label only; the writer never sees it (#1194).
export const isSavedAudioRole = role => ["music", "effects", "ambience", "dialogue"].includes(role ?? "music");

// Milliseconds as m:ss, keeping a saved fraction. Null unless a real range was saved.
function selectionLength(selection) {
  const { startMs, endMs } = selection ?? {};
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) return null;
  const total = Math.round(endMs - startMs);
  const seconds = String((total % 60_000) / 1000);
  return Math.floor(total / 60_000) + ":" + (/^\d(?:\.|$)/u.test(seconds) ? "0" : "") + seconds;
}

// Read only the saved document. Missing timing/feature content is not fabricated.
export function savedMusicPanels(document) {
  const spans = document?.rowAudioSpans;
  if (!Array.isArray(spans)) return [];
  const counts = new Map();
  for (const cue of spans) if (typeof cue?.id === "string") counts.set(cue.id, (counts.get(cue.id) ?? 0) + 1);
  return spans.filter(cue => cue && typeof cue.id === "string" && cue.id.trim().length > 0 &&
    counts.get(cue.id) === 1 && isSavedAudioRole(cue.role)).map(cue => {
    return {
      id: cue.id,
      title: soundTitle(cue),
      selection: selectionLength(cue.source?.researchSelection),
    };
  });
}

export function firstSavedMusicPanel(document) {
  // The legacy diagnostic URL remains Music-specific; the normal selected
  // occurrence uses savedMusicPanels for all roles.
  const panels = savedMusicPanels(document);
  return panels.find(panel => (document.rowAudioSpans.find(cue => cue?.id === panel.id)?.role ?? "music") === "music") ?? null;
}
