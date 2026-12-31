export function plainResearchCard(pin) {
  if (pin?.transcriptEvidence !== "none") return null;
  return {
    title: pin.title ?? pin.source.title ?? "Untitled clip",
    words: pin.text ?? pin.originalText ?? "",
    range: (pin.startMs / 1000).toFixed(3) + "–" + (pin.endMs / 1000).toFixed(3) + " s",
    hasLocalPreview: Boolean(pin.source.localFile),
  };
}
