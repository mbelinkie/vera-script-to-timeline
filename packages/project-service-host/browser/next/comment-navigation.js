// Read-only exact-identity navigation. Never match displayed text or move a caret.
export function uniqueCommentTarget(root, attribute, rowId) {
  if (!root || typeof rowId !== "string" || !rowId ||
      !["data-z20-block", "data-sitem"].includes(attribute)) return null;
  const matches = [...root.querySelectorAll("[" + attribute + "]")]
    .filter(node => node.getAttribute(attribute) === rowId);
  return matches.length === 1 ? matches[0] : null;
}

// The mark is navigation focus, not a saved comment highlight. Leaving the item
// removes it and restores its previous tab order; no persistent state is written.
export function revealCommentTarget(root, attribute, rowId) {
  const node = uniqueCommentTarget(root, attribute, rowId);
  if (!node || !node.isConnected || !node.getClientRects().length) return false;
  const original = node.getAttribute("tabindex");
  if (original === null) node.setAttribute("tabindex", "-1");
  const clear = () => {
    node.removeAttribute("data-comment-destination");
    if (original === null) node.removeAttribute("tabindex");
  };
  node.addEventListener("blur", clear, {once: true});
  node.setAttribute("data-comment-destination", "");
  node.focus({preventScroll: true});
  if (node.ownerDocument.activeElement !== node) {
    node.removeEventListener("blur", clear);
    clear();
    return false;
  }
  node.scrollIntoView({block: "center", inline: "nearest"});
  return true;
}
