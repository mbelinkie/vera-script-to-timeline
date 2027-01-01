import { instantiate as bodyRow } from "./dfz-body-row.generated.js";
import { instantiate as divider } from "./dfz-side-divider.generated.js";
import { instantiate as sidePanel } from "./dfz-side-panel.generated.js";

// The locked S03 r36 default puts the page scroller in a flex row with the side
// panel column beside it: a splitter, then the panel. The scroller keeps the
// remaining width (933 at 1280x800, 717 at 1024x768). Only the empty lifted shells
// belong here; the panel's contents and base are mounted through the `sidePanel` slot.
export function createBodyRow(document, viewport, closed = false) {
  const row = bodyRow(document, viewport, {});
  row.id = "next-body-row";
  const splitter = divider(document, viewport, {
    "0:data-stdiv": "1", "0:aria-orientation": "vertical", "0:aria-label": "Side panel divider",
  });
  const panel = sidePanel(document, viewport, {
    "0:id": "next-side-panel", "0:data-cmt-sidebar": "1", "0:aria-label": "Side panel",
  });
  if (closed) showSidebar([splitter, panel], false);
  return { row, splitter, panel };
}

// Keep the persistent sidePanel slot, but remove both flex items from layout.
// The lifted display declarations would otherwise override the hidden default.
export function showSidebar(nodes, open) {
  for (const node of nodes) {
    if (open) {
      node.removeAttribute("hidden");
      node.style.removeProperty("display");
    } else {
      node.setAttribute("hidden", "");
      node.style.display = "none";
    }
  }
}

// Which control or list a redrawn one replaces: its own names, not the values it shows.
const shown = /^data-(?:df-|next-)|count|state|hidden|version|variant/u;
const nameOf = node => node.localName + [...node.attributes]
  .filter(({ name }) => name.startsWith("data-") && !shown.test(name)).map(({ name, value }) => `\n${name}=${value}`).sort().join("");

/**
 * The reader's place in the side panel: what has focus, and how far each list is
 * scrolled. A script redraw keeps the panel, but an owner that lists the script's own
 * rows draws its part again. Focus goes back only if nothing else has taken it.
 */
export function holdPanelPlace(document) {
  const panel = document.getElementById("next-side-panel");
  if (!panel) return () => {};
  const active = panel.contains(document.activeElement) ? document.activeElement : null;
  const like = node => {
    const name = nameOf(node), same = root => [...root.querySelectorAll(node.localName)].filter(other => nameOf(other) === name);
    const at = same(panel).indexOf(node);
    return () => node.isConnected ? node : same(panel)[at];
  };
  const focused = active && like(active);
  const scrolled = [panel, ...panel.querySelectorAll("*")].filter(node => node.scrollTop > 0)
    .map(node => [node === panel ? () => panel : like(node), node.scrollTop]);
  return () => {
    for (const [find, top] of scrolled) {
      const node = find();
      if (node && node.scrollTop !== top) node.scrollTop = top;
    }
    const now = document.activeElement;
    if (focused && (!now || now === document.body)) focused()?.focus({ preventScroll: true });
  };
}
