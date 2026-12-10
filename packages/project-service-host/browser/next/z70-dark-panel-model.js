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
    };
  });
}

export function firstSavedMusicPanel(document) {
  return savedMusicPanels(document)[0] ?? null;
}
