// DF-56: detached, lifted chrome. Mounting and navigation belong to
// the region lifecycle; this renderer has no event handlers or network calls.
import * as normalToolbar from "./z56-sort-toolbar-sorting.generated.js";
import * as pendingToolbar from "./z56-sort-toolbar-sorting-pending.generated.js";
import * as normalStatus from "./z56-sort-status-sorting.generated.js";
import * as pendingStatus from "./z56-sort-status-sorting-pending.generated.js";
import * as back from "./z56-sort-back.generated.js";
import { sortingBarModel } from "./z56-sort-bar-model.js";

export const sortBarStyles = [normalToolbar, pendingToolbar, normalStatus, pendingStatus, back]
  .map(template => template.name + ".generated.css");

// Explicit slot maps are checked against both captured trees. Never fall back
// to example content if the lifted tree gains a new slot.
function instantiate(document, template, viewport, values) {
  const expected = new Set();
  function visit(node) {
    if (node.slot) expected.add(node.slot);
    for (const value of Object.values(node.attrs ?? {})) if (value.slot) expected.add(value.slot);
    for (const child of node.children ?? []) visit(child);
  }
  visit(template.variants[viewport].tree);
  for (const slot of expected) {
    if (typeof values[slot] !== "string") throw Error("Unbound Sorting chrome slot: " + slot);
  }
  for (const slot of Object.keys(values)) {
    if (!expected.has(slot)) throw Error("Unknown Sorting chrome slot: " + slot);
  }
  return template.instantiate(document, viewport, values);
}

export function renderSortToolbar(document, viewport, delta) {
  const model = sortingBarModel(delta);
  const root = instantiate(document, model.noUndo ? normalToolbar : pendingToolbar, viewport, {
    "0:data-otoolbar": "1",
    "0.0.0.0:text": "Sorting",
    "0.0.1:data-osub": "1",
    "0.0.1.0.0:text": model.changeLine,
    "0.2:data-oseltext": "1",
    "0.2.0.0:text": model.selectionLine,
    "0.3:data-omoveto": "1",
    "0.3.0:text": "Move to…",
    "0.4:data-ostashsel": "1",
    "0.4.0:text": "Stash selected",
    "0.5:data-oundo": "1",
    "0.5:title": "Undo (Ctrl/Cmd+Z)",
    "0.5.0:text": "↶ Undo",
    "0.6:data-odiscard": "1",
    "0.6.0:text": "Discard all",
  });
  if (delta?.live) {
    root.setAttribute("data-z56-live", "");
    for (const [marker, enabled] of [["data-omoveto", delta.canMove], ["data-oundo", delta.canUndo],
      ["data-odiscard", delta.canDiscard], ["data-ostashsel", delta.canStash]]) {
      root.querySelector("[" + marker + "]").setAttribute("aria-disabled", String(!enabled));
    }
  }
  root.id = "next-sort-toolbar";
  return root;
}

export function renderSortStatus(document, viewport, delta) {
  const model = sortingBarModel(delta);
  const root = instantiate(document, model.statusUndo ? pendingStatus : normalStatus, viewport, {
    "0:aria-live": "polite",
    "0:data-ostatusbar": "1",
    "0.0:data-ostatus": "1",
    "0.0:title": model.status,
    "0.0.0.0:text": model.status,
    ...(model.statusUndo ? {
      "0.1:data-ostatusundo": "1",
      "0.1.0:text": "Undo",
      "0.2.0.0:text": model.hint,
    } : { "0.1.0.0:text": model.hint }),
  });
  root.id = "next-sort-status";
  return root;
}

export function renderSortBack(document, viewport) {
  return instantiate(document, back, viewport, {
    "0:data-oback": "1",
    "0.0.0:text": "← Back to script",
  });
}
