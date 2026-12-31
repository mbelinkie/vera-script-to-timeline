// #1768: a status message lies over the top edge of the script page so it never pushes the
// text down. When the line being typed is under that edge, the message shows at the page's
// bottom edge instead. The text itself never moves. Clicks go through a message to the page
// under it, unless the message is long enough to scroll or offers words to copy.
function typingLine(document) {
  const active = document.activeElement;
  if (!active) return null;
  if (active.isContentEditable) {
    const selection = document.getSelection();
    const caret = selection?.rangeCount && active.contains(selection.focusNode) ? document.createRange() : null;
    caret?.setStart(selection.focusNode, selection.focusOffset);
    // An empty line has no caret box; its paragraph is the line.
    return caret?.getClientRects()[0] ?? active.getBoundingClientRect();
  }
  return active.matches("input, textarea") ? active.getBoundingClientRect() : null;
}

export function keepStatusOffTyping(document, status, offersCopy) {
  const window = document.defaultView;
  const place = () => {
    const page = status.textContent && document.getElementById("next-page-scroller")?.getBoundingClientRect();
    const copying = offersCopy();
    status.toggleAttribute("data-copy", copying);
    const line = page && !copying ? typingLine(document) : null;
    const strip = page ? status.offsetHeight : 0;
    const under = !!line && line.left < page.right && line.top < page.top + strip && line.bottom > page.top;
    status.toggleAttribute("data-low", under);
    status.toggleAttribute("data-through", !!page && !copying && status.scrollHeight <= status.clientHeight);
    if (under) status.style.setProperty("--status-drop", page.height - strip + "px");
    else status.style.removeProperty("--status-drop");
  };
  new window.MutationObserver(place).observe(status, { childList: true, characterData: true, subtree: true });
  for (const type of ["selectionchange", "focusin", "focusout", "scroll"]) document.addEventListener(type, place, { capture: true, passive: true });
  window.addEventListener("resize", place);
}
