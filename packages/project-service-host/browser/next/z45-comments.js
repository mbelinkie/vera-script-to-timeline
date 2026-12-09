import { renderSidePanelHeader } from "./z40-library-controls.js";
import { instantiate as list } from "./z45-comments-list.generated.js";

function inert(button) {
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("tabindex", "-1");
}

export function renderComments(document, viewport, view) {
  const title = renderSidePanelHeader(document, viewport, "Comments");
  const content = list(document, viewport, {"0:data-cmt-list": "1"}, {shallow: true});
  const status = text => {
    const element = document.createElement("p");
    element.setAttribute("role", "status");
    element.textContent = text;
    content.append(element);
  };
  if (!view) status("Comments unavailable in this session.");
  else {
    // Repeat a representative captured active item for the actual number of
    // saved threads, never materialize the design's eight example items.
    if (!view.groups.find(group => group.key === "active")?.count) status("No active discussions.");
    for (const group of view.groups) {
      const active = group.key === "active";
      const path = active ? "0.0" : "0.1";
      const values = {
        [path + ":aria-label"]: `${group.title}, ${group.count}`,
        [path + ":data-cmt-group"]: group.key,
      };
      const root = list(document, viewport, values, {path, shallow: true});
      if (active) {
        root.append(list(document, viewport, {
          "0.0.0.0.0.0:text": group.title, "0.0.0.1.0.0:text": String(group.count),
        }, {path: "0.0.0"}));
        for (const item of group.items) {
          root.append(list(document, viewport, {
            "0.0.1:data-cmt-item": item.id,
            "0.0.1:aria-label": `${item.target}. ${item.snippet}. ${item.meta}`,
            "0.0.1.0.0.0.0:text": item.target,
            "0.0.1.1.0.0:text": item.snippet,
            "0.0.1.2.0.0:text": item.meta,
          }, {path: "0.0.1"}));
        }
      } else {
        root.append(list(document, viewport, {
          "0.1.0:data-cmt-grp": group.key, "0.1.0.0.0.0:text": "▸",
          "0.1.0.1.0.0:text": group.title, "0.1.0.2.0.0:text": String(group.count),
        }, {path: "0.1.0"}));
      }
      content.append(root);
    }
  }
  for (const button of content.querySelectorAll("button")) inert(button);
  return [title, content];
}
