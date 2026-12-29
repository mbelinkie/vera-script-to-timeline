import { debt, condition, markUnavailable } from "./unavailable-control.js";
import { markThumbnail } from "./view-thumbnails.js";
import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { createTableCard } from "./z73-table-card.js";
import { insertCard } from "./z20-card-order.js";
import { cardLabel, savedGraphics } from "./z33-graphics-data.js";
export { cardLabel };
import * as defaultTemplate from "./z33-graphic-default.generated.js";
import * as viewerTemplate from "./z33-graphic-viewer.generated.js";

// The viewer template follows only the real access role.
export function graphicTemplate(receipt) {
  return isAuthoringReadOnly(scriptPageRole(receipt)) ? viewerTemplate : defaultTemplate;
}

// The lifted card and its ⋯ start inert. The Lower Third controller and visual
// menu region take over their own controls; other graphic roots (including
// Quote Box, which has no rebuilt per-use editor yet) remain unavailable.
// The separately designed Table card is wired by its own panel controller.
export function createGraphicCard(document, graphic, viewport, template = defaultTemplate) {
  if (graphic.table) return createTableCard(document, graphic, viewport, template === defaultTemplate);
  const values = {
    "0:data-slot": graphic.id,
    "0:aria-label": cardLabel(graphic),
    "0.0.0.0.0:text": graphic.number === null ? "" : String(graphic.number),
    "0.0.1.0.0:text": "Graphic",
    "0.1.0:aria-label": graphic.title,
    "0.1.0.0.0.0:text": graphic.pictureText,
    "0.1.1.0.0.0:text": graphic.title,
  };
  if (template === defaultTemplate) Object.assign(values, {
    "0.0.3:data-vmore": graphic.id,
    "0.0.3:aria-haspopup": "menu",
    "0.0.3:aria-label": "Visual actions: Trim, Change type, Stash, Comment, Delete",
    "0.0.3.0:text": "⋯",
  });
  const card = template.instantiate(document, viewport, values);
  markThumbnail(card, card.children[1], card.children[1].children[0], "design");
  card.setAttribute("data-z33-card", graphic.id);
  card.setAttribute("data-z33-payload", graphic.payloadId);
  card.setAttribute("data-z33-kind", graphic.kind);
  if (graphic.cutaway) card.setAttribute("data-z33-cutaway", "true");
  for (const control of [card, ...card.querySelectorAll("[data-vmore]")]) markUnavailable(control, "data-z33-unwired", control === card ? debt("script.card.graphic.open") : condition("script.card.menu.not-editing"));
  if (graphic.source?.kind === "graphic_revision") {
    card.setAttribute("data-z33-graphic", graphic.source.graphicId);
    card.setAttribute("data-z33-revision", graphic.source.revisionId);
  }
  if (graphic.sourceRemoved) {
    card.setAttribute("data-z33-quote-removed", "");
    const marker = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
    marker.setAttribute("data-z33-removed-marker", "");
    marker.append(document.createTextNode("Removed from Research"));
    card.append(marker);
  }
  if (graphic.lowerThird) card.setAttribute("data-z33-template-revision", graphic.lowerThird.templateRevision);
  return card;
}

// Mount only our full-card subtree in the matching saved row's existing right
// cell. Validate the complete join and build detached cards before publication.
export function mountGraphics(root, savedDocument, viewport, template = defaultTemplate) {
  const graphics = savedGraphics(savedDocument);
  if (root.id !== "z20-script" || root.querySelector("[data-z33-card]")) {
    throw Error("Invalid or already populated Z33 root");
  }
  const expected = new Map(graphics.map(graphic => [graphic.rowId, graphic.rowType]));
  const seen = new Set(), joined = new Map();
  for (const block of root.children) {
    const id = block.getAttribute("data-z20-block");
    if (!id || seen.has(id)) throw Error("Invalid or duplicate Z20 block identity");
    seen.add(id);
    if (!expected.has(id)) continue;
    const cells = side => [...block.children].filter(cell => cell.getAttribute("data-z20-mount") === side);
    const lefts = cells("left"), rights = cells("right");
    const left = lefts[0], right = rights[0];
    if (block.getAttribute("data-z20-kind") !== "row" ||
        block.getAttribute("data-z20-row-kind") !== expected.get(id) ||
        block.getAttribute("data-rowband") !== id ||
        lefts.length !== 1 || left.getAttribute("data-leftcell") !== id ||
        rights.length !== 1 || right.getAttribute("data-rowid") !== id) {
      throw Error("Invalid Z33 row slot: " + id);
    }
    const strips = [...right.children].filter(child => child.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) {
      throw Error("Invalid Z33 row strip: " + id);
    }
    joined.set(id, right);
  }
  if (joined.size !== expected.size) throw Error("Missing Z33 row slot");

  const mounts = graphics.map(graphic => ({
    right: joined.get(graphic.rowId), graphic,
    card: createGraphicCard(root.ownerDocument, graphic, viewport, template),
  }));
  const dispose = () => { for (const { card } of mounts) card.remove(); };
  try {
    // Sibling card regions mount independently. No new shared wrapper, lane,
    // insertion zone, or primary card is created here.
    for (const { right, graphic, card } of mounts) insertCard(right, savedDocument, "z33", graphic.id, card);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    resize(size) {
      if (!Object.hasOwn(template.variants, size)) throw Error("Unknown template viewport");
      // Both lifted trees are identical across the supported widths.
      for (const { card } of mounts) card.setAttribute("data-df-variant", size);
    },
  };
}
