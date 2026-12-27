import { confirmedEmptyLibrary } from "./z43-library-state-data.js";
import { instantiate as emptyTemplate } from "./z43-empty.generated.js";
import { instantiate as mediaTemplate } from "./z43-media.generated.js";

// Locked S03 r36 chrome. TL1104 retires the old Research wording but supplies
// no replacement empty-card copy; keep this transitional comparison pending.
// Every generated slot is bound explicitly.
const values = {
  empty: Object.freeze({
    "0:data-q30state": "empty",
    "0.0.0:text": "Nothing in the Library yet",
    "0.1.0:text": "Clips and quotes appear here once they are logged in VERA Research. Log one there, then place it from here.",
    "0.2:data-fp-research": "1",
    "0.2.0:text": "Open in VERA Research",
  }),
  media: Object.freeze({
    "0:data-q30state": "media",
    "0.0.0:text": "Pictures can’t be loaded right now",
    "0.1.0:text": "Quote text and citations still work. A quote placed now gets a Need to Find background you can replace later.",
  }),
};

/** The lifted status card for "empty" or "media"; null for anything else. */
export function renderLibraryStatus(document, viewport, status) {
  if (status !== "empty" && status !== "media") return null;
  const root = (status === "empty" ? emptyTemplate : mediaTemplate)(document, viewport, values[status]);
  // No implemented same-tab Research switch at this boundary. Use the
  // existing Library hover/focus note, with no handler or link.
  if (status === "empty") root.querySelector("button").setAttribute("data-z40-note", "");
  root.setAttribute("data-z43-status", status);
  return root;
}

// The card is the first child of the Z40 Library interior ([data-fpanel]),
// as in the locked design. No Library frame (another tab is open): no card.
export function mountLibraryStatus(ctx) {
  const status = ctx.savedProject?.libraryStatus;
  if (status !== "empty" && status !== "media") return;
  const quoteList = ctx.slots.get("libraryQuotes");
  const footageList = ctx.slots.get("libraryFootage");
  const library = quoteList?.parentNode;
  if (!library || library.getAttribute?.("data-fpanel") !== "1") return;
  let node, observer;
  function render() {
    if (status === "empty" && !confirmedEmptyLibrary(status, quoteList, footageList)) {
      node?.remove();
      node = undefined;
      return;
    }
    const viewport = ctx.viewport();
    if (node?.parentNode === library && node.getAttribute("data-df-variant") === viewport) return;
    const next = renderLibraryStatus(ctx.document, viewport, status);
    if (node && node.parentNode === library) node.replaceWith(next);
    else {
      node?.remove();
      library.prepend(next);
    }
    node = next;
  }
  ctx.defer(() => {
    observer?.disconnect();
    node?.remove();
    node = undefined;
  });
  render();
  ctx.onResize(render);
  const Observer = ctx.document.defaultView?.MutationObserver;
  if (status === "empty" && Observer && footageList) {
    observer = new Observer(render);
    observer.observe(quoteList, { childList: true, attributes: true, attributeFilter: ["data-z42-state"] });
    observer.observe(footageList, { childList: true });
  }
}
