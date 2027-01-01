import { refreshLibraryButtons } from "./z41-library-selection.js";
import { bindResearchCapture } from "./z44-research-capture.js";
import { condition, markUnavailable, controlDescriptor } from "./unavailable-control.js";
import { appendImportMark } from "./library-import-mark.js";
import { canEditAuthoring } from "./authoring-role.js";
import * as article from "./z42-quote-article.generated.js";
import * as sharedArticle from "./z42-quote-article-shared.generated.js";
import * as articleUnavailable from "./z42-quote-article-unavailable.generated.js";
import * as articleUsed from "./z42-quote-article-used.generated.js";
import * as sharedArticleUsed from "./z42-quote-article-shared-used.generated.js";
import * as book from "./z42-quote-book.generated.js";
import * as bookUnavailable from "./z42-quote-book-unavailable.generated.js";
import * as interview from "./z42-quote-interview.generated.js";
import { mountQuoteUses } from "./z42-quote-uses.js";
import { authorizedQuoteCatalog } from "./z42-catalog.js";

export const quoteTemplates = [article, sharedArticle, articleUnavailable, articleUsed,
  sharedArticleUsed, book, bookUnavailable, interview];

export function quoteTemplate(card, picture = "unavailable", shared = false) {
  // The lifted used footer is common to all sources, including missing media.
  if (card.useCount > 0) return shared ? sharedArticleUsed : articleUsed;
  if (picture === "available") {
    return card.presentationKind === "book" ? book : shared ? sharedArticle : article;
  }
  if (picture === "missing" && card.presentationKind === "interview") return interview;
  return card.presentationKind === "book" ? bookUnavailable : articleUnavailable;
}

const sourceLabels = { article: "Web page", book: "Book", interview: "Interview", unknown: "Research quote" };
function loggedMetadata(card) {
  if (card.importMark) return ""; // r3: the import mark takes this line's place.
  const date = card.loggedAt ? new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", timeZone: "UTC",
  }).format(new Date(card.loggedAt)) : "";
  return [sourceLabels[card.presentationKind] ?? sourceLabels.unknown,
    card.loggerName ? "Logged by " + card.loggerName : date ? "Logged" : "", date].filter(Boolean).join(" · ");
}

function pictureCaption(picture, shared, template) {
  if (picture === "available") return shared ? "Picture · same article source" :
    template === book ? "Picture · book source" : "Picture";
  if (picture === "missing") return template === interview ?
    "No picture · placing it adds a Need to Find background" : "No picture available";
  return "Picture unavailable";
}

const cardOwners = new WeakMap();
export const ownedQuoteCard = node => cardOwners.get(node);

export function renderQuoteCard(document, viewport, card, { picture = "unavailable", shared = false, pictureUrl, placement, uses, capture, readOnly = false, current = () => false } = {}) {
  const template = quoteTemplate(card, picture, shared);
  const usage = card.useCount === 1 ? "Used once" : "Used " + card.useCount + " times";
  const citation = card.citationParts ?? { before: card.citation, italic: "", after: "" };
  const content = {
    "0.0.1.0.0.0:text": card.text,
    "0.0.1.1.0.0:text": card.speaker,
    "0.0.1.2.0.0:text": citation.before,
    "0.0.1.2.1.0.0:text": citation.italic,
    "0.0.1.2.2.0:text": citation.after,
    "0.1.0.0:text": pictureCaption(picture, shared, template),
    "0.2.0.0.0:text": loggedMetadata(card),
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
        key === "0.2.1:aria-label" && card.useCount ? usage : "Place in script…";
    } else if (key.endsWith(":title")) values[key] = card.title;
    else values[key] = card.itemId;
  }
  const root = template.instantiate(document, viewport, values);
  // The interview lift has an empty italic element, not an italic text slot.
  if (!Object.hasOwn(values, "0.0.1.2.1.0.0:text") && citation.italic) {
    root.querySelector("[data-q30cite]").querySelector("i").append(document.createTextNode(citation.italic));
  }
  const suppress = event => { event.preventDefault(); event.stopPropagation(); };
  root.setAttribute("draggable", "false");
  root.addEventListener("dragstart", suppress);
  for (const button of root.querySelectorAll("button")) {
    if (readOnly && button.getAttribute("data-q30place") !== null) { button.remove(); continue; }
    if (placement && button.getAttribute("data-q30place") !== null) {
      button.removeAttribute("aria-disabled");
      button.setAttribute("draggable", "false");
      placement.bind(root, button, card, picture, current);
      continue;
    }
    if (uses && button.getAttribute("data-q30used") !== null && card.useCount > 0) {
      button.removeAttribute("aria-disabled");
      button.setAttribute("draggable", "false");
      button.setAttribute("aria-label", usage + (card.useCount === 1 ? ". Go to it in the script" : ". Show the script locations"));
      if (card.useCount > 1) {
        button.setAttribute("aria-haspopup", "menu");
        button.setAttribute("aria-expanded", "false");
      }
      button.addEventListener("click", event => {
        suppress(event);
        uses.open(root, button, card);
      });
      continue;
    }
    if (button.getAttribute("data-q30used") !== null) button.setAttribute("data-audit-controller", String(!!uses));
    // Keep the other affordances inert.
    button.setAttribute("aria-disabled", "true");
    markUnavailable(button, "data-z42-unwired", controlDescriptor(button, {
      "data-q30place": condition("library.quote.place.no-capability"),
      "data-q30used": condition("library.quote.uses.none")
    }));
    button.setAttribute("draggable", "false");
    button.addEventListener("click", suppress);
    button.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") suppress(event);
    });
  }
  if (capture && !readOnly) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Add quote to Stash";
    button.setAttribute("data-z44-capture-quote", "");
    bindResearchCapture(button, capture, () => ({ kind: "quote", researchProjectId: card.projectId,
      itemId: card.itemId, itemVersion: card.itemVersion, sourceId: card.sourceId }), current);
    root.append(button);
  }
  if (picture === "available" && typeof pictureUrl === "string" && pictureUrl.startsWith("blob:")) {
    // CSSOM assignment of the locally created, decoded Blob URL; do not insert
    // an extra image node or use a URL supplied by the catalog.
    root.querySelector("[data-q30cardpic]").style.backgroundImage = "url(" + JSON.stringify(pictureUrl) + ")";
  }
  for (const [key, value] of Object.entries({
    "data-z42-card": card.itemId, "data-z42-project": card.projectId,
    "data-z42-source": card.sourceId, "data-z42-version": card.itemVersion,
    "data-z42-text": card.text, "data-z42-use-count": card.useCount,
    "data-z42-picture": picture, "data-z42-kind": card.presentationKind,
  })) root.setAttribute(key, String(value));
  appendImportMark(document, [...root.querySelectorAll("[data-df-node]")].find(node => node.getAttribute("data-df-node") === "0.2.0"), card.importMark);
  cardOwners.set(root, card);
  return root;
}

// Decode only a Blob from the authorized thumbnail reader. A failed decode,
// cancellation or stale mount never publishes a URL into the Library.
async function decodePicture(document, blob, signal, current) {
  const view = document.defaultView;
  if (!current() || signal.aborted || !(blob instanceof Blob) ||
      !["image/png", "image/jpeg", "image/webp"].includes(blob.type)) return null;
  let url, image, timer, onAbort;
  const release = () => {
    image?.removeAttribute("src");
    if (url) { view.URL.revokeObjectURL(url); url = undefined; }
  };
  try {
    url = view.URL.createObjectURL(blob);
    image = document.createElementNS("http://www.w3.org/1999/xhtml", "img");
    image.setAttribute("alt", "");
    image.setAttribute("draggable", "false");
    image.setAttribute("src", url);
    const stop = new Promise((_, reject) => {
      onAbort = () => reject(new Error("Picture cancelled"));
      signal.addEventListener("abort", onAbort, { once: true });
      timer = view.setTimeout(onAbort, 12_000);
    });
    await Promise.race([image.decode(), stop]);
    if (!current() || signal.aborted || !image.naturalWidth || !image.naturalHeight) {
      release();
      return null;
    }
    return { url, release };
  } catch {
    release();
    return null;
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (timer !== undefined) view.clearTimeout(timer);
  }
}

// The same saved quote, however often the script now uses it.
const sameQuote = (a, b) => JSON.stringify({ ...a, useCount: 0 }) === JSON.stringify({ ...b, useCount: 0 });

const owners = new WeakSet();
// Pages that have already made their first quote mount.
const mounted = new WeakSet();

// Only mount inside Z40's real quote list; never create an alternate sidebar.
export function mountLibraryQuotes(ctx, read = authorizedQuoteCatalog) {
  const list = ctx.slots.get("libraryQuotes");
  const saved = ctx.savedProject;
  if (!list || !saved || saved.libraryPending) return;
  if (owners.has(list) || list.querySelector("[data-z42-card]")) throw new Error("Duplicate Z42 card owner");
  owners.add(list);
  let disposed = false, nodes = [], drawn = null, handedOver = false;
  let pictures = new Set();
  // A script redraw shows the same cards at once and reads the catalog again behind them.
  const kept = ctx.carry?.(() => {
    handedOver = drawn !== null;
    return drawn && { entries: drawn, pictures };
  });
  const controller = new AbortController();
  const current = () => !disposed && ctx.savedProject === saved &&
    ctx.slots.get("libraryQuotes") === list && ctx.params?.get("project") === saved.project.projectId;
  const uses = mountQuoteUses(ctx, list, current);
  function clear() {
    uses?.close();
    for (const node of nodes) node.remove();
    nodes = [];
    drawn = null;
    if (!handedOver) for (const picture of pictures) picture.release();
    pictures = new Set();
  }
  function draw(entries) {
    drawn = entries;
    nodes = entries.map(entry => renderQuoteCard(ctx.document, ctx.viewport(), entry.card, { ...entry, uses, capture: ctx.edits, readOnly: !ctx.edits?.writable || !canEditAuthoring(saved.headerContext?.role), placement: ctx.edits?.writable && canEditAuthoring(saved.headerContext?.role)
      ? ctx.slots.get("quotePlacement") : null, current: () => current() && ctx.edits?.writable && canEditAuthoring(saved.headerContext?.role) }));
    list.append(...nodes);
    if (typeof ctx.edits?.state === "function") {
      refreshLibraryButtons(ctx.document, ctx.edits.state()?.document ?? saved.head.document, saved.runtimePace?.wpm);
    }
    list.setAttribute("data-z42-state", "available");
  }
  function render() {
    if (!current()) { controller.abort(); clear(); list.removeAttribute("data-z42-state"); return; }
    uses?.close();
    // All eight lifted trees are identical across their two viewports.
    for (const node of nodes) node.setAttribute("data-df-variant", ctx.viewport());
  }
  ctx.defer(() => {
    disposed = true;
    uses?.dispose();
    controller.abort();
    clear();
    list.removeAttribute("data-z42-state");
    owners.delete(list);
  });
  ctx.onResize(render);
  if (!current()) return;
  if (kept) {
    pictures = kept.pictures;
    draw(kept.entries);
  } else list.setAttribute("data-z42-state", "loading");
  let proof = "";
  try { proof = ctx.document.defaultView?.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
  const request = (path, options) => ctx.document.defaultView.fetch(path, options);
  const reads = Promise.resolve().then(() => {
    if (current()) return read(saved, request, proof, controller.signal, current);
  }).then(async result => {
    if (!current()) return;
    if (result?.status !== "available") {
      clear();
      list.setAttribute("data-z42-state", "unavailable");
      return;
    }
    const seen = new Set();
    const entries = result.cards.map(card => {
      const shared = card.presentationKind === "article" && seen.has(card.sourceId);
      if (card.presentationKind === "article") seen.add(card.sourceId);
      // A picture already shown for this exact saved quote is not read again.
      const before = kept?.entries.find(entry => entry.picture === "available" && sameQuote(entry.card, card));
      return { card, shared, picture: before?.picture ?? "unavailable", pictureUrl: before?.pictureUrl };
    });
    const loaded = new Set();
    // Bound concurrent media reads, retaining the authorized card identity.
    // Publish in catalog order once the optional media has settled.
    let index = 0;
    async function worker() {
      while (current() && index < entries.length) {
        const entry = entries[index++];
        if (entry.pictureUrl) continue;
        try {
          const media = await result.readPicture?.(entry.card);
          if (!current()) return;
          if (media?.status === "missing") entry.picture = "missing";
          else if (media?.status === "available") {
            const decoded = await decodePicture(ctx.document, media.blob, controller.signal, current);
            if (!decoded) continue;
            if (!current()) { decoded.release(); return; }
            pictures.add(decoded);
            loaded.add(decoded);
            entry.picture = "available";
            entry.pictureUrl = decoded.url;
          }
        } catch { /* Keep the quote and the unavailable cue. */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, entries.length) }, worker));
    if (!current()) { clear(); return; }
    // Nothing new: leave the cards, and whatever has focus among them, alone.
    if (drawn && !loaded.size && JSON.stringify(drawn) === JSON.stringify(entries)) return;
    uses?.close();
    for (const node of nodes) node.remove();
    draw(entries);
  }).catch(() => {
    clear();
    if (current()) list.setAttribute("data-z42-state", "unavailable");
  });
  // Only the first load waits for the quotes. A script redraw must not: it restores scroll
  // and focus, and draws the next edit, only after every read it waits on has finished.
  if (mounted.has(ctx)) { ctx.readyAfter?.(reads); return; }
  mounted.add(ctx);
  return reads;
}
