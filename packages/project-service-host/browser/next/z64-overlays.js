// One transient basic-authoring overlay per document. Each existing feature
// keeps its own renderer, action dispatch and focus rules.
const active = new WeakMap();

export function claimOverlay(document, close) {
  const prior = active.get(document);
  if (prior === close) return;
  active.delete(document);
  prior?.(false);
  active.set(document, close);
}

/** #1979: a collaborator's change waits while a menu is open. */
export const overlayOpen = document => active.has(document);

export function releaseOverlay(document, close) {
  if (active.get(document) === close) active.delete(document);
}

export function dismissOverlay(document) {
  const close = active.get(document);
  active.delete(document);
  close?.(false);
}
