import { libraryStatus } from "./z43-library-state-data.js";
import { instantiate as emptyTemplate } from "./z43-empty.generated.js";
import { instantiate as mediaTemplate } from "./z43-media.generated.js";

// Locked S03 chrome, not catalog data. All slots must be explicitly bound.
const emptyValues = Object.freeze({
  "0:data-q30state": "empty",
  "0.0.0:text": "Nothing in the Library yet",
  "0.1.0:text": "Clips and quotes appear here once they are logged in VERA Research. Log one there, then place it from here.",
  "0.2:data-fp-research": "1",
  "0.2.0:text": "Open in VERA Research",
});
const mediaValues = Object.freeze({
  "0:data-q30state": "media",
  "0.0.0:text": "Pictures can’t be loaded right now",
  "0.1.0:text": "Quote text and citations still work. A quote placed now gets a Need to Find background you can replace later.",
});

function render(document, viewport, status) {
  if (!status) return null;
  const root = status === "empty"
    ? emptyTemplate(document, viewport, emptyValues)
    : mediaTemplate(document, viewport, mediaValues);
  root.setAttribute("data-z43-status", status);
  // The lifted button is type=button with no handler, link or mutation.
  return root;
}

export function renderLibraryStatus(document, viewport, evidence) {
  return render(document, viewport, libraryStatus(evidence));
}

// Own just the status node. Z12 moves panel children before our resize hook;
// replacing our root in place preserves neighboring content and order.
export function mountZ43(host, viewport, evidence) {
  const status = libraryStatus(evidence);
  let node = render(host.ownerDocument, viewport, status);
  let currentViewport = viewport;
  let disposed = false;
  if (node) host.append(node);
  return {
    resize(nextHost, nextViewport) {
      if (disposed || !node) return;
      if (nextViewport !== currentViewport) {
        const replacement = render(nextHost.ownerDocument, nextViewport, status);
        if (node.parentNode === nextHost) node.replaceWith(replacement);
        else {
          node.remove();
          nextHost.append(replacement);
        }
        node = replacement;
        currentViewport = nextViewport;
      } else if (node.parentNode !== nextHost) {
        nextHost.append(node);
      }
    },
    dispose() {
      disposed = true;
      node?.remove();
      node = null;
    },
  };
}
