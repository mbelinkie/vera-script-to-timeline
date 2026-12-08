import { instantiate } from "./dfz-footer.generated.js";

// Match spokenTokensV2 for active narration only. Excluded rows, directions,
// headings, supporting items and Stash never contribute to this count.
export function spokenWordCount(document) {
  return document.activeDraft.blocks.reduce((count, block) => {
    if (block.type !== "narration" || block.state !== "active" ||
        block.plainDirection === true) return count;
    return count + block.tokens.filter((token) => token.spoken !== false).length;
  }, 0);
}

// The saved project contract has no narration pace or resolved runtime/picture
// change totals. Do not substitute the prototype's sample metrics or estimate
// from visual slot counts (returns, continuous footage and transitions differ).
export function footerBindings(document) {
  const main = "Runtime not estimated · no narration pace set";
  const sub = spokenWordCount(document).toLocaleString("en-US") + " spoken words · no pace set";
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
    "0.3.0.0.0.0:text": "Picture changes and transitions unavailable",
    "0.3.1:data-r34rt": "1",
    "0.3.1:aria-label": main + ". " + sub + ". Read-only draft.",
    "0.3.1:title": main,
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
  return footer;
}
