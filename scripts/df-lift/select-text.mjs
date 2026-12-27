/* global document, NodeFilter, window */
// Shared real pointer gesture for reference capture, measure, and seeded acceptance.
export async function selectText(page, locator, startOffset, endOffset, endLocator) {
  // Resolve native text carets, then use real pointer input rather than a
  // prototype state setter. Visual range controls are not narration.
  const point = async (loc, offset, end) => loc.evaluate((element, { offset, end }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.parentElement.closest("[data-cap]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.length) nodes.push(walker.currentNode);
    let rest = offset === "end" ? nodes.reduce((n, node) => n + node.length, 0) : offset;
    for (const node of nodes) {
      if (rest < node.length || rest === node.length && (end || node === nodes.at(-1))) {
        const range = document.createRange();
        range.setStart(node, rest);
        range.collapse(true);
        const rect = range.getBoundingClientRect();
        if (!rect.height) throw Error("Text selection caret has no visible geometry");
        return { x: rect.left, y: rect.top + rect.height / 2 };
      }
      rest -= node.length;
    }
    throw Error("Text selection offset outside prose");
  }, { offset, end });
  await locator.scrollIntoViewIfNeeded();
  const last = endLocator ?? locator;
  let start = await point(locator, startOffset, false);
  let end = await point(last, endOffset, true);
  // Bring the actual endpoint carets into the visible scroller together.
  // A tall prose element may be partly visible while its last words are not.
  await locator.evaluate((element, { start, end }) => {
    const scroller = element.closest("[data-scroller]");
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    // Chromium autoscrolls a native drag whose pointer is near a scroller edge, which
    // moves the text out from under the pointer mid-gesture. Keep both carets well
    // inside the scroller, centring them when they fit.
    const top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
    const lowest = Math.max(start.y, end.y), highest = Math.min(start.y, end.y);
    const guard = 96;
    if (lowest - highest <= bottom - top - 2 * guard) {
      if (highest < top + guard || lowest > bottom - guard) {
        scroller.scrollTop += (highest + lowest) / 2 - (top + bottom) / 2;
      }
    } else if (lowest > bottom - 12) scroller.scrollTop += lowest - (bottom - 12);
    else if (highest < top + 12) scroller.scrollTop -= top + 12 - highest;
  }, { start, end });
  start = await point(locator, startOffset, false);
  end = await point(last, endOffset, true);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try { await page.mouse.move(end.x, end.y, { steps: 12 }); }
  finally { await page.mouse.up(); }
}
