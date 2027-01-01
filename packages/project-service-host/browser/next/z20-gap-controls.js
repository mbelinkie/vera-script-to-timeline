// #1853: one mount-owned authoring surface at the incoming row edge.
// Keep both existing cell mounts and root child order unchanged.
import { rowGaps } from "../row-model.js";
import { captureGap, resolveGap } from "./z20-gap-model.js";
import { z20Blocks } from "./z20-model.js";
import { transitionPanel } from "./z74-transition-panel.js";

export function mountGapControls(root, savedDocument, edits, openMenu) {
  if (!edits?.writable) return () => {};
  const document = root.ownerDocument, view = document.defaultView;
  const bands = new Map([...root.children].map(band => [band.getAttribute("data-rowband"), band]));
  const names = new Map(z20Blocks(savedDocument).map(block => [block.id, block.name]));
  const surfaces = [], cleanups = [], focusReleases = [];
  const transitions = transitionPanel(root, edits, openMenu);
  let disposed = false, gesture;
  const releasePointer = () => {
    const active = gesture;
    gesture = undefined;
    if (!active) return;
    if (active.timer !== undefined) view.clearTimeout(active.timer);
    void active.release();
  };
  const onUp = event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    // Allow the click to acquire its own hold first; off-target releases too.
    gesture.timer = view.setTimeout(releasePointer, 0);
  };
  const onCancel = event => { if (gesture?.id === event.pointerId) releasePointer(); };
  view.addEventListener("pointerup", onUp);
  view.addEventListener("pointercancel", onCancel);
  view.addEventListener("blur", releasePointer);
  const current = () => !disposed && root.isConnected;
  const sync = () => {
    for (const surface of surfaces) surface.hidden = !edits.writable;
    if (!edits.writable) {
      transitions.close(false);
      releasePointer();
      for (const release of focusReleases) release();
    }
  };
  for (const destination of rowGaps(savedDocument.activeDraft.blocks)) {
    const capture = captureGap(savedDocument, destination);
    if (!capture) continue;
    const bound = resolveGap(savedDocument, capture);
    const band = bands.get(capture.toRowId);
    if (!band || !bound) continue;
    const surface = document.createElement("div");
    surface.setAttribute("data-z20-gap-from", capture.fromRowId);
    surface.setAttribute("data-z20-gap-to", capture.toRowId);
    surface.setAttribute("role", "group");
    surface.setAttribute("aria-label", "Script row divider between " + names.get(bound.from.id) + " and " + names.get(bound.to.id));
    surface.className = "z20-gap";
    let focusRelease, busy = false;
    const releaseFocus = () => { const release = focusRelease; focusRelease = undefined; void release?.(); };
    focusReleases.push(releaseFocus);
    const onFocus = () => { if (!focusRelease && current() && edits.writable) focusRelease = edits.holdBlurRefresh(); };
    const onBlur = event => { if (!surface.contains(event.relatedTarget)) releaseFocus(); };
    const onDown = event => {
      if (event.button !== 0 || !event.target.closest?.("[data-z20-gap-action]") ||
          !current() || !edits.writable || busy) return;
      releasePointer();
      gesture = { id: event.pointerId, surface, release: edits.holdBlurRefresh() };
    };
    surface.addEventListener("focusin", onFocus);
    surface.addEventListener("focusout", onBlur);
    surface.addEventListener("pointerdown", onDown);
    const releaseOwnPointer = () => { if (gesture?.surface === surface) releasePointer(); };
    const button = (action, label, kind, accessible = label) => {
      const node = document.createElement("button");
      node.type = "button";
      node.setAttribute("data-z20-gap-action", action);
      node.setAttribute("aria-label", accessible);
      node.textContent = label;
      node.addEventListener("click", async () => {
        if (busy || !current() || !edits.writable) { releaseOwnPointer(); return; }
        busy = true;
        try {
          // Capture is the painted pair, never a freshly chosen neighbour.
          if (kind === "add_row_transition" || kind === "edit_row_transition") {
            await transitions.open(node, capture, bound, names);
          } else {
            await edits.gapAction(capture, kind, { current });
          }
        } finally {
          busy = false;
          releaseOwnPointer();
        }
      });
      return node;
    };
    surface.append(button("add-row", "+ Add row", "create_row", "Add row"));
    if (bound.saved) {
      const chip = document.createElement("span");
      chip.className = "z20-gap-chip";
      chip.setAttribute("data-z20-transition-id", bound.saved.id);
      if (bound.introSwish) surface.setAttribute("data-z83-swish", "");
      const label = button("edit-transition", bound.introSwish ? "Swish" : bound.saved.effect + (bound.saved.settings.durationFrames ? " · " + bound.saved.settings.durationFrames + "f" : ""), "edit_row_transition", "Edit " + bound.saved.effect);
      chip.append(label, button("remove-transition", "Remove", "remove_row_transition",
        "Remove transition " + bound.saved.effect));
      surface.append(chip);
    } else if (bound.canAdd) {
      surface.append(button("add-transition", "+ Add transition", "add_row_transition",
        "Add transition between " + names.get(bound.from.id) + " and " + names.get(bound.to.id)));
    } else if (bound.transitionUnavailableReason) {
      const reason = document.createElement("span");
      reason.className = "z20-gap-reason";
      reason.textContent = bound.transitionUnavailableReason;
      surface.append(reason);
    }
    band.append(surface);
    surfaces.push(surface);
    cleanups.push(() => {
      surface.removeEventListener("focusin", onFocus);
      surface.removeEventListener("focusout", onBlur);
      surface.removeEventListener("pointerdown", onDown);
      releaseFocus(); surface.remove();
    });
  }
  const unsubscribe = edits.subscribe(sync);
  sync();
  return () => {
    disposed = true;
    transitions.close(false);
    unsubscribe();
    view.removeEventListener("pointerup", onUp);
    view.removeEventListener("pointercancel", onCancel);
    view.removeEventListener("blur", releasePointer);
    releasePointer();
    for (const cleanup of cleanups) cleanup();
  };
}
