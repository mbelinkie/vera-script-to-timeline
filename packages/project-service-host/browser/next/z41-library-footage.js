import * as unused from "./z41-footage-unlabeled-plain-default.generated.js";
import * as single from "./z41-footage-used-single-plain-default.generated.js";
import * as multiple from "./z41-footage-used-multiple-default.generated.js";

export function footageTemplate(card) {
  const count = card.scriptCount;
  return count > 1 ? multiple : count === 1 ? single : unused;
}

function duration(card) {
  return card.startMs === null ? "Duration unavailable" :
    ((card.endMs - card.startMs) / 1000).toFixed(1) + " s";
}

function usesLabel(card) {
  const count = card.scriptCount;
  return "Used " + count + (count === 1 ? " time" : " times");
}

// Bind only authorized fields. The public catalog currently omits notes and
// labels, so use the source title and no label chips; don't invent search marks.
export function renderFootageCard(document, viewport, card) {
  const template = footageTemplate(card);
  const { tree, slots } = template.variants[viewport];
  const values = {};
  const metadata = [duration(card), card.loggedAt ? "logged " + card.loggedAt.slice(0, 10) : null].filter(Boolean).join(" · ");
  const text = {
    "0.0.1.0.0.0:text": card.title,
    "0.0.1.1.0.0:text": metadata,
    "0.2.0.0.0.0:text": usesLabel(card),
  };
  for (const slot of slots) {
    const [path, attr] = slot.key.split(":");
    if (slot.kind === "media") continue;
    if (slot.kind === "text") {
      values[slot.key] = text[slot.key] ?? "";
    } else if (attr === "aria-label" || attr === "title") {
      values[slot.key] = card.title;
    } else {
      values[slot.key] = attr === "aria-haspopup" ? "false" : "1";
    }
    if (attr.startsWith("data-f")) values[slot.key] = card.clipId;
    if (path === "0.0.0" && attr === "aria-label") values[slot.key] = "Thumbnail unavailable: " + card.title;
  }
  // The shared generator intentionally rejects <mark>; compose the plain
  // saved transcript from the lifted container. Rebuild only the two
  // ancestors needed to omit unavailable label chips.
  function render(node) {
    const attrs = node.attrs ?? {};
    if (Object.hasOwn(attrs, "data-flab")) return null;
    const isTranscript = Object.hasOwn(attrs, "data-ftr");
    const part = template.instantiate(document, viewport, values, { path: node.path, shallow: true });
    if (node.tag === "button") {
      part.setAttribute("aria-disabled", "true");
      part.setAttribute("disabled", "");
      if (Object.hasOwn(attrs, "data-fthumb")) {
        part.append(document.createTextNode("Unavailable"));
        return part;
      }
      if (Object.hasOwn(attrs, "data-ftitle")) part.setAttribute("aria-label", "Preview unavailable: " + card.title);
      if (Object.hasOwn(attrs, "data-fplace")) {
        part.setAttribute("aria-label", "Place footage (unavailable)");
        part.append(document.createTextNode("Place in script…"));
        return part;
      }
      if (Object.hasOwn(attrs, "data-flabadd")) {
        part.setAttribute("aria-label", "Add label (unavailable)");
        part.append(document.createTextNode("+ Label"));
        return part;
      }
      if (Object.hasOwn(attrs, "data-fpill")) {
        part.setAttribute("aria-label", usesLabel(card) + " (navigation unavailable)");
      }
    }
    if (isTranscript) {
      part.append(document.createTextNode(card.transcript));
      return part;
    }
    for (const child of node.children ?? []) {
      if (child.tag) {
        const element = render(child);
        if (element) part.append(element);
      } else if (child.slot) {
        part.append(document.createTextNode(values[child.slot] ?? ""));
      } else if (typeof child.whitespace === "string") {
        part.append(document.createTextNode(child.whitespace));
      }
    }
    return part;
  }
  const root = render(tree);
  for (const [name, value] of Object.entries({
    "data-z41-card": card.clipId, "data-z41-title": card.title, "data-z41-project": card.projectId,
    "data-z41-version": card.clipVersion, "data-z41-start-ms": card.startMs ?? "",
    "data-z41-end-ms": card.endMs ?? "", "data-z41-script-count": card.scriptCount,
    "data-z41-stash-count": card.stashCount, "data-z41-media": "unavailable",
  })) root.setAttribute(name, String(value));
  return root;
}

// Z40 owns the list. No competing panel or list, even if it is not installed.
export function mountLibraryFootage(ctx) {
  const catalog = ctx.savedProject?.libraryFootage;
  const list = ctx.slots.get("libraryFootage");
  if (!list) return;
  if (list.querySelector("[data-z41-card]")) throw new Error("Duplicate Z41 card owner");
  if (catalog?.status !== "available") return;
  let nodes = [];
  function dispose() {
    for (const node of nodes) node.remove();
    nodes = [];
  }
  ctx.defer(dispose);
  function render() {
    const target = ctx.slots.get("libraryFootage");
    if (!target) { dispose(); return; }
    const next = catalog.cards.map(card => renderFootageCard(ctx.document, ctx.viewport(), card));
    dispose();
    target.append(...next);
    nodes = next;
  }
  render();
  ctx.onResize(render);
}
