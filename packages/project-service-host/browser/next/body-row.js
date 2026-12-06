import { instantiate as bodyRow } from "./dfz-body-row.generated.js";
import { instantiate as divider } from "./dfz-side-divider.generated.js";
import { instantiate as sidePanel } from "./dfz-side-panel.generated.js";

// The locked S03 r36 default puts the page scroller in a flex row with the side
// panel column beside it: a splitter, then the panel. The scroller keeps the
// remaining width (933 at 1280x800, 717 at 1024x768). Only the empty lifted shells
// belong here; the panel's contents and base are mounted through the `sidePanel` slot.
export function createBodyRow(document, viewport) {
  const row = bodyRow(document, viewport, {});
  row.id = "next-body-row";
  const splitter = divider(document, viewport, {
    "0:data-stdiv": "1", "0:aria-orientation": "vertical", "0:aria-label": "Side panel divider",
  });
  const panel = sidePanel(document, viewport, {
    "0:id": "next-side-panel", "0:data-cmt-sidebar": "1", "0:aria-label": "Side panel",
  });
  return { row, splitter, panel };
}
