import { debt, condition, markUnavailable, identifyUnavailable, controlDescriptor } from "./unavailable-control.js";
import * as unused from "./z41-footage-unused-default.generated.js";
import * as single from "./z41-footage-used-single-default.generated.js";
import * as multiple from "./z41-footage-used-multiple-default.generated.js";
import { labelColors, loggedDate } from "./z41-library-data.js";

// r36 has one card; the lifted samples differ only in the usage footer. Labels
// repeat the lifted label chip, as r36's sc-for does.
export function footageTemplate(card) {
  const count = card.scriptCount;
  return count > 1 ? multiple : count === 1 ? single : unused;
}

// r36 fpItems / r27: the card's words, from the catalog.
function usedLabel(count) {
  return count === 1 ? "Used once" : count ? "Used " + count + " times" : "";
}

export function cardText(card) {
  const count = card.scriptCount, { title, labels } = card;
  const seconds = card.startMs === null ? null : ((card.endMs - card.startMs) / 1000).toFixed(1) + "s";
  const date = loggedDate(card.loggedAt);
  return {
    aria: title + ". " + (count ? usedLabel(count) : "Not in the script yet") + ". " +
      (labels.length ? "Labels: " + labels.join(", ") : "No labels") + ".",
    // r36 also names who logged it; the catalog has only their Research id.
    meta: [seconds, date ? "logged " + date : null].filter(Boolean).join(" · "),
    preview: "Preview " + title + " at its logged range",
    used: usedLabel(count),
    goAria: count === 1 ? "Used once. Go to it in the script" : "Used " + count + " times. Show the " + count + " script locations",
  };
}

// The shared generator refuses <mark> (no search marks from a sample). r36 always
// draws the trim mark; with no known trim it is empty, so build it as the
// generator builds an element: its lifted attributes and node path.
function emptyMark(document, node, values) {
  const mark = document.createElementNS(node.namespace, "mark");
  for (const [name, v] of Object.entries(node.attrs ?? {})) mark.setAttribute(name, typeof v === "string" ? v : values[v.slot]);
  mark.setAttribute("data-df-node", node.path);
  return mark;
}

// The header and transcript have the same paths in every sample; the footer
// (pill and Place) is found by its r36 data attribute.
const LABEL = "0.0.1.2.0";
const footer = node => Object.keys(node.attrs ?? {}).find(name => name === "data-fpill" || name === "data-fplace");

const cardOwners = new WeakMap();
export const ownedLibraryCard = node => cardOwners.get(node);

export function renderFootageCard(document, viewport, card, colors = labelColors([card]), preview = false) {
  const template = footageTemplate(card);
  const { tree } = template.variants[viewport];
  const words = cardText(card), count = card.scriptCount;
  let label = "";
  const text = {
    "0.0.1.0.0": () => card.title, "0.0.1.1.0": () => words.meta, "0.0.1.2.0.1.0": () => label,
    "0.0.1.2.0.2": () => "×", "0.0.1.2.1": () => "+ Label", "0.0.1.2.0": () => "+ Label",
    "0.1.0": () => card.transcript, "0.1.1.0": () => "", "0.1.2": () => "",
    "data-fpill": () => words.used, "data-fplace": () => "Place in script…",
  };
  const attrs = {
    "0": { "aria-label": () => words.aria, title: () => preview ? "Preview at its logged range" : "Preview and dragging are not available yet." },
    "0.0.0": { "aria-label": () => words.preview }, "0.0.1.0": { "aria-label": () => words.preview },
    "0.0.1.2.0.1": { "aria-label": () => "Show only clips labelled " + label },
    "0.0.1.2.0.2": { "aria-label": () => "Remove the label " + label + " from " + card.title, title: () => "Remove label" },
    "add": { "aria-label": () => "Add a label to " + card.title },
    "0.1.1": { title: () => "" },
    "data-fpill": { "aria-label": () => words.goAria, "aria-haspopup": () => count > 1 ? "menu" : "false" },
    "data-fplace": { "aria-label": () => "Place " + card.title + " in the script…" },
  };
  // Every slot gets an explicit value; data-f* name this clip, or a label its own name.
  function values(node, key) {
    const out = {};
    for (const [name, v] of Object.entries(node.attrs ?? {})) {
      if (!v || typeof v !== "object" || !v.slot) continue;
      out[v.slot] = /^data-flab(?!s|add)/u.test(name) ? label : name.startsWith("data-f") ? card.clipId :
        attrs[key]?.[name]?.() ?? "";
    }
    return out;
  }
  function build(node, owner) {
    const own = footer(node) ?? owner;
    const key = own ?? (Object.hasOwn(node.attrs ?? {}, "data-flabadd") ? "add" : node.path);
    const part = node.tag === "mark" ? emptyMark(document, node, values(node, key))
      : template.instantiate(document, viewport, values(node, key), { path: node.path, shallow: true });
    if (node.tag === "button") {
      if (count === 1 && own === "data-fpill") part.setAttribute("data-z41-jump", "0");
      else if (!(preview && ["0.0.0", "0.0.1.0"].includes(node.path))) markUnavailable(part, "data-z41-unwired", controlDescriptor(part, {
      "data-fthumb": condition("library.footage.preview-thumb.no-range"),
      "data-ftitle": condition("library.footage.preview-title.no-range"),
      "data-flabfilter": debt("library.footage.label-filter"),
      "data-flabrm": debt("library.footage.label-remove"),
      "data-flabadd": debt("library.footage.label-add"),
      "data-fpill": debt("library.footage.multiple-uses"),
      "data-fplace": debt("library.footage.place")
    }));
    }
    if (node.path === LABEL + ".0") part.style?.setProperty("background-color", colors.get(label) ?? "");
    for (const child of node.children ?? []) {
      if (child.tag && child.path === LABEL && Object.hasOwn(child.attrs ?? {}, "data-flab")) {
        for (const name of card.labels) {
          label = name;
          part.append(build(child, own));
        }
      } else if (child.tag) {
        part.append(build(child, own));
      } else if (child.slot) {
        part.append(document.createTextNode(text[own ?? node.path]?.() ?? ""));
      } else if (typeof child.whitespace === "string") {
        part.append(document.createTextNode(child.whitespace));
      }
    }
    return part;
  }
  const root = build(tree);
  for (const [name, v] of Object.entries({
    "data-z41-card": card.clipId, "data-z41-title": card.title, "data-z41-project": card.projectId,
    "data-z41-version": card.clipVersion, "data-z41-start-ms": card.startMs ?? "",
    "data-z41-end-ms": card.endMs ?? "", "data-z41-script-count": card.scriptCount,
    "data-z41-stash-count": card.stashCount, "data-z41-media": "unavailable",
  })) root.setAttribute(name, String(v));
  root.setAttribute("data-audit-controller", String(!!preview));
  if (preview) { root.setAttribute("data-z55-preview", ""); root.setAttribute("tabindex", "0"); }
  else identifyUnavailable(root, condition("library.footage.preview.no-range"));
  cardOwners.set(root, card);
  return root;
}

// Z40 owns the list. No competing panel or list, even if it is not installed.
export function mountLibraryFootage(ctx) {
  const catalog = ctx.savedProject?.libraryFootage;
  const list = ctx.slots.get("libraryFootage");
  if (!list) return;
  if (list.querySelector("[data-z41-card]")) throw new Error("Duplicate Z41 card owner");
  if (catalog?.status !== "available") return;
  const colors = labelColors(catalog.cards);
  let nodes = [];
  function dispose() {
    for (const node of nodes) node.remove();
    nodes = [];
  }
  ctx.defer(dispose);
  // "Used once" goes to the clip's one use in the script (Z31's footage jump, r36 r12Goto).
  function jump(event) {
    const button = event.target?.closest?.("[data-z41-jump]");
    const card = button?.closest("[data-z41-card]");
    if (!card || !list.contains(card)) return;
    event.preventDefault();
    ctx.document.dispatchEvent(new ctx.document.defaultView.CustomEvent("vera:footage-jump", {
      detail: { clipId: card.getAttribute("data-z41-card"), index: Number(button.getAttribute("data-z41-jump")) },
    }));
  }
  list.addEventListener?.("click", jump);
  ctx.defer(() => list.removeEventListener?.("click", jump));
  function render() {
    const target = ctx.slots.get("libraryFootage");
    if (!target) { dispose(); return; }
    const next = catalog.cards.map(card => renderFootageCard(ctx.document, ctx.viewport(), card, colors, Boolean(ctx.savedProject?.actorId && ctx.savedProject?.requestHeaders && card.startMs !== null)));
    dispose();
    if (ctx.edits?.writable) for (const node of next) {
      node.setAttribute("data-z53-library", "");
      if (!node.hasAttribute("data-z55-preview")) {
        identifyUnavailable(node, condition("library.footage.preview.no-range"));
        node.title = "Preview is not available yet.";
      }
    }
    target.append(...next);
    nodes = next;
  }
  render();
  ctx.onResize(render);
}
