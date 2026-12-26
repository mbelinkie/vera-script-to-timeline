import { debt, condition, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import * as header from "./z45-comments-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { instantiate as list } from "./z45-comments-list.generated.js";
import { typePill } from "./comment-types.js";

// r36's list (S03 Integrated Authoring r36, `cmVList`). The lift captured the
// Comments-open state, whose first item holds keyboard focus, so every thread
// uses the second, unfocused item (0.0.2) and focus is drawn by z45-comments.css.
const ITEM = "0.0.2";
const EMPTY = "No active discussions. Select words in a row, open a visual, or hover a row or the gap between rows to start one.";

// Closing the sidebar, and opening a discussion that DF-58 (Z58) cannot show
// yet, are not built: those controls look as designed and say "Not available
// yet" on hover or focus.

function note(document, text, marker) {
  const element = document.createElement("span");
  element.setAttribute(marker, "");
  element.textContent = text;
  return element;
}

function item(document, viewport, thread) {
  const button = list(document, viewport, {
    [ITEM + ":data-cmt-item"]: thread.id,
    [ITEM + ":aria-label"]: thread.aria,
    [ITEM + ".0.0.0.0:text"]: thread.target,
    [ITEM + ".1.0.0:text"]: thread.snippet,
    [ITEM + ".2.0.0:text"]: thread.meta,
  }, {path: ITEM});
  if (thread.type) {
    button.setAttribute("data-cmt-type", thread.type);
    button.children[0].prepend(typePill(document, thread.type));
  }
  // r36 draws an orphaned or resolved thread's reason after its target (`it.status`).
  if (thread.status) button.children[0].append(note(document, thread.status, "data-z45-status"));
  return button;
}

/** `expanded` holds the keys of the collapsible groups the reader has opened;
 * `openable` the threads whose discussion Z58 opens. */
export function renderComments(document, viewport, view, expanded = new Set(), openable = new Set()) {
  const title = renderSidePanelHeader(document, viewport, header, "Comments");
  const content = list(document, viewport, {"0:data-cmt-list": "1"}, {shallow: true});
  if (!view) {
    const status = note(document, "Comments unavailable in this session.", "data-z45-note");
    status.setAttribute("role", "status");
    content.append(status);
  } else {
    if (!view.groups.find(group => group.key === "active")?.count) content.append(note(document, EMPTY, "data-z45-note"));
    for (const group of view.groups) {
      const active = group.key === "active";
      const path = active ? "0.0" : "0.1";
      const root = list(document, viewport, {
        [path + ":aria-label"]: `${group.title}, ${group.count}`,
        [path + ":data-cmt-group"]: group.key,
      }, {path, shallow: true});
      const open = active || expanded.has(group.key);
      if (active) {
        root.append(list(document, viewport, {
          "0.0.0.0.0.0:text": group.title, "0.0.0.1.0.0:text": String(group.count),
        }, {path: "0.0.0"}));
      } else {
        const toggle = list(document, viewport, {
          "0.1.0:data-cmt-grp": group.key, "0.1.0.0.0.0:text": open ? "▾" : "▸",
          "0.1.0.1.0.0:text": group.title, "0.1.0.2.0.0:text": String(group.count),
        }, {path: "0.1.0"});
        toggle.setAttribute("aria-expanded", String(open));
        root.append(toggle);
      }
      if (open) for (const thread of group.items) root.append(item(document, viewport, thread));
      content.append(root);
    }
  }
  for (const el of [title, content]) {
    for (const button of el.querySelectorAll("button")) {
      if (button.hasAttribute("data-cmt-item")) button.setAttribute("data-audit-controller", String(openable.has(button.getAttribute("data-cmt-item"))));
      if (!button.hasAttribute("data-cmt-grp") && !openable.has(button.getAttribute("data-cmt-item"))) markUnavailable(button, "data-z45-unwired", controlDescriptor(button, {
        "data-cmt-side-close": debt("comments.close"),
        "data-cmt-item": condition("comments.thread.no-controller")
      }));
    }
  }
  return [title, content];
}
