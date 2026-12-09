import { instantiate } from "./dfz-footer.generated.js";

const nf = (n) => n.toLocaleString("en-US");
const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

// Match spokenTokensV2 for active narration only. Excluded rows, directions,
// headings, supporting items and Stash never contribute to this count.
export function spokenWordCount(document) {
  return document.activeDraft.blocks.reduce((count, block) => {
    if (block.type !== "narration" || block.state !== "active" ||
        block.plainDirection === true) return count;
    return count + block.tokens.filter((token) => token.spoken !== false).length;
  }, 0);
}

// The rows in the cut: active narration and visual-only rows (sections are dividers).
function cutRows(document) {
  return document.activeDraft.blocks.filter((block) =>
    block.type === "visual_only" || (block.type === "narration" && block.state === "active"));
}

// A row's main-level pictures, as r36's trSeq(): a cutaway sits above the main
// level and its return resumes the parent, so neither starts a main-level picture.
function mainPictures(row) {
  if (row.type === "visual_only") return 1 + (row.additionalVisuals?.length ?? 0);
  return (row.primaryVisualSequence?.slots ?? []).filter((slot) =>
    slot.kind === "content" && slot.relation?.kind !== "cutaway").length;
}

// r36 trBounds(): a cut between consecutive pictures in a row, one between each
// pair of rows, and the start and end of the cut.
export function pictureChangeCount(document) {
  const rows = cutRows(document);
  if (!rows.length) return 0;
  const inRows = rows.reduce((count, row) => count + Math.max(mainPictures(row) - 1, 0), 0);
  return inRows + (rows.length - 1) + 2;
}

// Saved row transitions that apply; one still waiting for review does not.
export function transitionCount(document) {
  return (document.rowTransitions ?? []).filter((item) => item.state === "active").length;
}

// The saved project has no narration pace, so r36's no-pace runtime wording
// applies. Its visual-only total needs the timeline frame rate, which the
// document does not carry, so it is left out rather than guessed.
export function footerBindings(document) {
  const main = "Runtime not estimated · no narration pace set";
  const sub = nf(spokenWordCount(document)) + " spoken words · no pace set";
  return {
    "0:data-product-footer": "1",
    "0.0:data-zone": "1",
    "0.1:data-zone": "2",
    "0.1.0:aria-live": "polite",
    "0.1.0:aria-atomic": "true",
    "0.2:data-zone": "3",
    "0.2:aria-label": "Bulk selection",
    "0.3:data-zone": "4",
    "0.3.0:id": "next-picture-count",
    "0.3.0.0.0.0:text": plural(pictureChangeCount(document), "picture change") + " · " +
      plural(transitionCount(document), "transition"),
    "0.3.1:data-r34rt": "1",
    // r36's label. The button looks and reads as designed; until Project settings
    // exist in /next/ it does nothing and says "Not available yet" on hover or focus.
    "0.3.1:aria-label": main + ". " + sub + ". Opens Project settings, Narration pace.",
    "0.3.1:title": "",
    "0.3.1.0:data-r34rt-main": "1",
    "0.3.1.0.0.0:text": main,
    "0.3.1.1:data-r34rt-sub": "1",
    "0.3.1.1.0.0:text": sub,
    "0.4:data-zone": "5",
  };
}

export function createFooter(document, viewport, savedProject) {
  const footer = instantiate(document, viewport, footerBindings(savedProject.head.document));
  footer.id = "next-footer";
  footer.querySelector("[data-r34rt]").setAttribute("data-next-unwired", "");
  return footer;
}
