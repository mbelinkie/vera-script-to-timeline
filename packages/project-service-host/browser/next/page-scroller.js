import { instantiate as scroller } from "./dfz-page-scroller.generated.js";
import { instantiate as change } from "./dfz-change-shell.generated.js";
import { instantiate as tabpanel } from "./dfz-tabpanel-shell.generated.js";
import { instantiate as page } from "./dfz-page-shell.generated.js";
import { instantiate as body } from "./dfz-doc-body-shell.generated.js";

// Only the locked shell belongs here. Later row drafts mount into next-doc-body.
export function createPageScroller(document, viewport, savedProject, params, preferences) {
  const root = scroller(document, viewport, { "0:data-scroller": "1" });
  root.id = "next-page-scroller";
  const section = change(document, viewport, {
    "0:data-change": savedProject.project.projectId,
    "0:aria-label": savedProject.project.title + " — Draft",
  });
  // Until the header tabs exist, the enclosing named section labels the panel.
  section.id = "next-script-change";
  const panel = tabpanel(document, viewport, {
    "0:id": "next-script-panel",
    "0:aria-labelledby": "next-script-change",
  });
  const sheet = page(document, viewport, {});
  sheet.id = "next-narration";
  const rowMount = body(document, viewport, {});
  rowMount.id = "next-doc-body";
  // r36 scales the whole document body (not the page or surrounding chrome).
  const size = preferences?.get().size ?? (params?.get("text") === "small" ? 80 : 100);
  if (size !== 100) rowMount.style.zoom = String(size / 100);
  sheet.append(rowMount);
  panel.append(sheet);
  section.append(panel);
  root.append(section);
  return { root, rowMount };
}
