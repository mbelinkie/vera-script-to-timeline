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
  return spans.filter(cue => cue && typeof cue.id === "string" && cue.id.length > 0 &&
    (cue.role ?? "music") === "music").map(cue => {
    const title = cue.source?.researchSelection?.title;
    return {
      id: cue.id,
      title: typeof title === "string" && title.trim() ? title : "Saved music cue",
      selection: selectionLength(cue.source?.researchSelection),
    };
  });
}

export function firstSavedMusicPanel(document) {
  return savedMusicPanels(document)[0] ?? null;
}
