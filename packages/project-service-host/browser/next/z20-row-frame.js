import { condition, markUnavailable } from "./unavailable-control.js";
import { isAuthoringReadOnly } from "./authoring-role.js";
import { z20Blocks } from "./z20-model.js";
import { instantiate as section } from "./z20-section.generated.js";
import { instantiate as viewerSection } from "./z20-section-viewer.generated.js";
import { instantiate as row } from "./z20-row.generated.js";
import { instantiate as strip } from "./z20-rowstrip.generated.js";
import { instantiate as viewerStrip } from "./z20-rowstrip-viewer.generated.js";
import { instantiate as rowMarks } from "./z20-rowmarks.generated.js";

// r36's own ids: "rm-" + safeId(row).
const safeId = id => String(id).replace(/[^A-Za-z0-9_-]/gu, "_");
const quoted = name => "“" + name + "”";
// These controls look exactly as designed but are not wired yet. Each says
// "Not available yet" on hover or keyboard focus (z20-row-frame.css) and does nothing.

// Role is supplied only from the verified receipt. Missing roles use read-only chrome.
export function createZ20Block(document, block, viewport, role, comments) {
  const viewer = isAuthoringReadOnly(role);
  let element;
  if (block.kind === "heading") {
    const values = {
      "0:data-sechead": block.id,
      "0.0:data-section": block.id,
      "0.0.0.0:text": block.title,
    };
    element = viewer ? viewerSection(document, viewport, values) : section(document, viewport, {
      ...values, "0.2:data-secmore": block.id, "0.2:aria-haspopup": "menu",
      "0.2:aria-label": "Section actions for " + block.menuTitle + ": Rename, Delete break", "0.2.0:text": "⋯",
    });
    if (!viewer) {
      element.children[2].setAttribute("data-audit-controller", "false");
      markUnavailable(element.children[2], "data-z20-unwired", condition("script.section.menu.no-controller"));
    }
  } else {
    element = row(document, viewport, {
      "0:data-rowband": block.id, "0.0:data-leftcell": block.id, "0.1:data-rowid": block.id,
    });
    element.setAttribute("data-z20-row-kind", block.type);
    if (block.sectionId !== null) element.setAttribute("data-z20-section-id", block.sectionId);
    const left = element.children[0];
    const right = element.children[1];
    left.setAttribute("data-z20-mount", "left");
    right.setAttribute("data-z20-mount", "right");
    // The row's comment marks come first in the left cell; the prose mounts after them.
    const marks = { "0:data-cmt-rowmarks": block.id };
    const commentable = comments ? comments.available() : !viewer;
    left.append(!commentable ? rowMarks(document, viewport, marks, { shallow: true }) : rowMarks(document, viewport, {
      ...marks, "0.0:data-cmt-addrow": block.id,
      "0.0:aria-label": "Start a discussion on the whole row " + quoted(block.name), "0.0.0:text": "+ Comment on row",
    }));
    if (commentable) {
      const button = left.children[0].children[0];
      button.setAttribute("data-audit-controller", String(!!comments));
      if (comments) button.addEventListener("click", () => {
        if (comments.available()) comments.open(block.id);
      });
      // Local design/preview has no account comment capability.
      else markUnavailable(button, "data-z20-unwired", condition("script.row.comment.no-account"));
    }
    const values = { "0:data-rowstrip": block.id };
    const rowStrip = viewer ? viewerStrip(document, viewport, values) : strip(document, viewport, {
      ...values, "0.1:data-rowmenu": block.id, "0.1:id": "rm-" + safeId(block.id),
      "0.1:aria-haspopup": "menu", "0.1:aria-label": "Row actions for " + quoted(block.name) + ": Stash, Delete row",
      "0.1.0:text": "⋯",
    });
    if (!viewer) {
      rowStrip.children[1].setAttribute("data-audit-controller", "false");
      markUnavailable(rowStrip.children[1], "data-z20-unwired", condition("script.row.menu.no-controller"));
    }
    right.append(rowStrip);
  }
  element.setAttribute("data-z20-block", block.id);
  element.setAttribute("data-z20-kind", block.kind);
  return element;
}

export function mountZ20(frame, savedDocument, role, pageMedia, comments) {
  const document = frame.ownerDocument;
  const view = document.defaultView;
  const blocks = z20Blocks(savedDocument);
  const breakpoint = view.getComputedStyle(frame).getPropertyValue("--bp-compact").trim();
  if (!/^\d+px$/u.test(breakpoint)) throw new Error("Missing locked compact breakpoint");
  // The page owns one answer for every region; the locked breakpoint is the standalone default.
  const media = pageMedia ?? view.matchMedia("(max-width: " + breakpoint + ")");
  const viewport = () => media.matches ? "1024x768" : "1280x800";
  const root = document.createElement("div");
  root.id = "z20-script";
  const size = viewport();
  root.append(...blocks.map((block) => createZ20Block(document, block, size, role, comments)));
  // Both generated variants have identical trees and slots. Change the style
  // variant in place, preserving child mounts and any sibling-owned content.
  const resize = () => {
    for (const element of root.querySelectorAll("[data-df-lift^='z20-']")) {
      element.setAttribute("data-df-variant", viewport());
    }
  };
  frame.append(root);
  media.addEventListener("change", resize);
  return { root, dispose() { media.removeEventListener("change", resize); root.remove(); } };
}
