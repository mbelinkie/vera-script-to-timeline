import { isPlainResearchClipV2, researchClipTitleV2 } from "../../contracts/src/research-plain-clip.ts";

export function plainResearchCard(pin) {
  if (!isPlainResearchClipV2(pin)) return null;
  return {
    title: researchClipTitleV2(pin),
    words: pin.text ?? pin.originalText ?? "",
    range: (pin.startMs / 1000).toFixed(3) + "–" + (pin.endMs / 1000).toFixed(3) + " s",
    hasLocalPreview: Boolean(pin.source.localFile),
  };
}
