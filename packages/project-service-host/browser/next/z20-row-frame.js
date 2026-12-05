import { z20Blocks } from "./z20-model.js";
import { instantiate as section } from "./z20-section.generated.js";
import { instantiate as viewerSection } from "./z20-section-viewer.generated.js";
import { instantiate as row } from "./z20-row.generated.js";
import { instantiate as strip } from "./z20-rowstrip.generated.js";
import { instantiate as viewerStrip } from "./z20-rowstrip-viewer.generated.js";

// Role is supplied only by a caller with authoritative access information.
// The current /next/ receipt has no role; its default chrome is purely inert.
export function createZ20Block(document, block, viewport, role) {
  const viewer = role === "viewer";
  let element;
  if (block.kind === "heading") {
    const values = {
      "0:data-sechead": block.id,
      "0.0:data-section": block.id,
      "0.0.0.0:text": block.title,
    };
    element = viewer ? viewerSection(document, viewport, values) : section(document, viewport, {
      ...values, "0.2:data-secmore": block.id, "0.2:aria-haspopup": "menu",
      "0.2:aria-label": "Section menu: " + block.title, "0.2.0:text": "⋯",
    });
  } else {
    element = row(document, viewport, {
      "0:data-rowband": block.id, "0.0:data-leftcell": block.id, "0.1:data-rowid": block.id,
    });
    element.setAttribute("data-z20-row-kind", block.type);
    element.setAttribute("aria-label", block.label);
    if (block.sectionId !== null) element.setAttribute("data-z20-section-id", block.sectionId);
    const left = element.children[0];
    const right = element.children[1];
    left.setAttribute("data-z20-mount", "left");
    right.setAttribute("data-z20-mount", "right");
    const values = { "0:data-rowstrip": block.id };
    right.append(viewer ? viewerStrip(document, viewport, values) : strip(document, viewport, {
      ...values, "0.1:data-rowmenu": block.id, "0.1:id": "z20-row-menu-" + block.id,
      "0.1:aria-haspopup": "menu", "0.1:aria-label": "Row menu: " + block.label, "0.1.0:text": "⋯",
    }));
  }
  element.setAttribute("data-z20-block", block.id);
  element.setAttribute("data-z20-kind", block.kind);
  return element;
}

export function mountZ20(frame, savedDocument, role) {
  const document = frame.ownerDocument;
  const view = document.defaultView;
  const blocks = z20Blocks(savedDocument);
  const breakpoint = view.getComputedStyle(frame).getPropertyValue("--bp-compact").trim();
  if (!/^\d+px$/u.test(breakpoint)) throw new Error("Missing locked compact breakpoint");
  const media = view.matchMedia("(max-width: " + breakpoint + ")");
  const viewport = () => media.matches ? "1024x768" : "1280x800";
  const root = document.createElement("div");
  root.id = "z20-script";
  // Temporary owner-only scrolling until the separate page shell lands.
  root.style.overflowY = "auto";
  root.style.minHeight = "0";
  root.style.flex = "1 1 auto";
  const size = viewport();
  root.append(...blocks.map((block) => createZ20Block(document, block, size, role)));
  // Both generated variants have identical trees and slots. Change the style
  // variant in place, preserving child mounts and any sibling-owned content.
  const resize = () => {
    for (const element of root.querySelectorAll("[data-df-lift^='z20-']")) {
      element.setAttribute("data-df-variant", viewport());
    }
  };
  frame.append(root);
  media.addEventListener("change", resize);
  return () => { media.removeEventListener("change", resize); root.remove(); };
}
