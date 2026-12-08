import * as unavailable from "./z42-quote-article-unavailable.generated.js";
import * as used from "./z42-quote-article-used.generated.js";
import { authorizedQuoteCatalog } from "./z42-catalog.js";

export const quoteTemplates = [unavailable, used];
export const quoteTemplate = card => card.useCount > 0 ? used : unavailable;

export function renderQuoteCard(document, viewport, card) {
  const template = quoteTemplate(card);
  const usage = card.useCount === 1 ? "Used once" : "Used " + card.useCount + " times";
  const content = {
    "0.0.1.0.0.0:text": card.text,
    "0.0.1.1.0.0:text": card.speaker,
    "0.0.1.2.0.0:text": card.citation,
    "0.1.0.0:text": "Picture not loaded in this draft",
    "0.2.0.0.0:text": card.loggedAt ? "Logged " + card.loggedAt.slice(0, 10) : "",
    "0.2.1.0.0:text": usage,
  };
  const values = {};
  for (const slot of template.variants[viewport].slots) {
    const key = slot.key;
    if (slot.kind === "media") continue;
    if (slot.kind === "text") {
      values[key] = key === "0.2.1.0:text" || key === "0.2.2.0:text" ? "Place in script…" : content[key] ?? "";
    } else if (key.endsWith(":aria-label")) {
      values[key] = key.startsWith("0:") ? card.title :
        key === "0.2.1:aria-label" && card.useCount ? usage + " (navigation unavailable)" : "Place quote (unavailable)";
    } else if (key.endsWith(":title")) values[key] = card.title;
    else values[key] = card.itemId;
  }
  // Public DTO lacks source kind, picture availability and citation italic span.
  // Use a generic lifted shape, no guessed source type, image or citation style.
  const root = template.instantiate(document, viewport, values);
  for (const button of root.querySelectorAll("button")) {
    button.setAttribute("disabled", "");
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("draggable", "false");
  }
  for (const [key, value] of Object.entries({
    "data-z42-card": card.itemId, "data-z42-project": card.projectId,
    "data-z42-source": card.sourceId, "data-z42-version": card.itemVersion,
    "data-z42-text": card.text, "data-z42-use-count": card.useCount,
    "data-z42-picture": "not-loaded",
  })) root.setAttribute(key, String(value));
  return root;
}

const owners = new WeakSet();

// Only mount inside Z40's real quote list; never create an alternate sidebar.
export function mountLibraryQuotes(ctx, read = authorizedQuoteCatalog) {
  const list = ctx.slots.get("libraryQuotes");
  const saved = ctx.savedProject;
  if (!list || !saved) return;
  if (owners.has(list) || list.querySelector("[data-z42-card]")) throw new Error("Duplicate Z42 card owner");
  owners.add(list);
  let disposed = false, cards = [], nodes = [];
  const controller = new AbortController();
  const current = () => !disposed && ctx.savedProject === saved &&
    ctx.slots.get("libraryQuotes") === list && ctx.params?.get("project") === saved.project.projectId;
  function clear() {
    for (const node of nodes) node.remove();
    nodes = [];
  }
  function render() {
    if (!current()) { clear(); list.removeAttribute("data-z42-state"); return; }
    // The lifted trees/slots are identical across both viewports: CSS alone
    // changes the layout. Keep each actual card and its sibling mounts intact.
    if (nodes.length) {
      for (const node of nodes) node.setAttribute("data-df-variant", ctx.viewport());
      return;
    }
    nodes = cards.map(card => renderQuoteCard(ctx.document, ctx.viewport(), card));
    list.append(...nodes);
  }
  ctx.defer(() => {
    disposed = true;
    controller.abort();
    clear();
    list.removeAttribute("data-z42-state");
    owners.delete(list);
  });
  ctx.onResize(render);
  if (!current()) return;
  list.setAttribute("data-z42-state", "loading");
  let proof = "";
  try { proof = ctx.document.defaultView?.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
  const request = (path, options) => ctx.document.defaultView.fetch(path, options);
  return Promise.resolve().then(() => {
    if (current()) return read(saved, request, proof, controller.signal, current);
  }).then(result => {
    if (!current()) return;
    cards = result?.status === "available" ? result.cards : [];
    render();
    list.setAttribute("data-z42-state", result?.status === "available" ? "available" : "unavailable");
  }).catch(() => {
    if (!current()) return;
    cards = [];
    clear();
    list.setAttribute("data-z42-state", "unavailable");
  });
}
